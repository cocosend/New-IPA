import UIKit
import WebKit
import Metal
import Combine
import Capacitor

/// Proxy delegate wrapping Capacitor's `bridge.webViewDelegationHandler` so all
/// standard navigation callbacks keep working while reliably intercepting
/// `webViewWebContentProcessDidTerminate(_:)` with crash-loop protection.
public final class ArtssWebNavigationProxy: NSObject, WKNavigationDelegate {
    private weak var forwardingTarget: WKNavigationDelegate?
    private let onProcessTerminated: (WKWebView) -> Void

    public init(
        forwardingTarget: WKNavigationDelegate?,
        onProcessTerminated: @escaping (WKWebView) -> Void
    ) {
        self.forwardingTarget = forwardingTarget
        self.onProcessTerminated = onProcessTerminated
        super.init()
    }

    public override func responds(to aSelector: Selector!) -> Bool {
        if aSelector == #selector(WKNavigationDelegate.webViewWebContentProcessDidTerminate(_:)) {
            return true
        }
        return super.responds(to: aSelector) || (forwardingTarget?.responds(to: aSelector) ?? false)
    }

    public override func forwardingTarget(for aSelector: Selector!) -> Any? {
        if aSelector == #selector(WKNavigationDelegate.webViewWebContentProcessDidTerminate(_:)) {
            return nil
        }
        if let target = forwardingTarget, target.responds(to: aSelector) {
            return target
        }
        return super.forwardingTarget(for: aSelector)
    }

    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        onProcessTerminated(webView)
    }
}

/// Hybrid Capacitor + Native Metal 4/3 DJ controller (Option A).
/// Renders the full PWA DJ console (`DjReleaseUI`) in an opaque `WKWebView`
/// and mounts real native `MetalJogHostView` (Metal 4 / Metal 3 + 240 Hz `JogPhysicsEngine` + Haptics)
/// directly over the Deck A & Deck B jog slots with adaptive Pure White / Dark Obsidian exterior surfaces
/// and live 28-skin custom artwork loading via `DeckCoverTextureStore`.
open class MainViewController: CAPBridgeViewController {
    private static let obsidianColor = UIColor(red: 10.0 / 255.0, green: 10.0 / 255.0, blue: 12.0 / 255.0, alpha: 1.0)
    private static let pureWhiteColor = UIColor.white
    private static let maxRecoveriesPerWindow = 3
    private static let recoveryWindowSeconds: TimeInterval = 30.0
    private static let homeURL = URL(string: "capacitor://localhost/")!

    private var navigationProxy: ArtssWebNavigationProxy?
    private var terminationTimestamps: [TimeInterval] = []
    private var isDarkTheme: Bool = false

    private let deckAPhysics = JogPhysicsEngine(initialPlaying: false)
    private let deckBPhysics = JogPhysicsEngine(initialPlaying: false)
    private var jogHostA: MetalJogHostView?
    private var jogHostB: MetalJogHostView?
    private var tonearmA: ArtssTonearmOverlayView?
    private var tonearmB: ArtssTonearmOverlayView?
    private var coverRevisionCancellable: AnyCancellable?
    private var selectionA = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCyan)
    private var selectionB = JogSkinSelection(family: .silverCarbon, silverCarbonVariant: .silverCarbonCrimson)
    private var lastTouchStateA: Bool = false
    private var lastTouchStateB: Bool = false
    private var lastRenderAngleA: Double = 0.0
    private var lastRenderAngleB: Double = 0.0
    private var lastEventTimeA: TimeInterval = 0.0
    private var lastEventTimeB: TimeInterval = 0.0

    override open var preferredStatusBarStyle: UIStatusBarStyle {
        isDarkTheme ? .lightContent : .darkContent
    }

    override open func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.setURLSchemeHandler(
            ArtssLocalCrateSchemeHandler.shared,
            forURLScheme: ArtssLocalCrateSchemeHandler.scheme
        )
        return config
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(ArtssAudioSessionPlugin())
        bridge?.registerPluginInstance(ArtssHapticsPlugin())
        bridge?.registerPluginInstance(LocalCratePlugin())
        bridge?.registerPluginInstance(ArtssNativeStoragePlugin())
        bridge?.registerPluginInstance(ArtssNativeJogPlugin(controller: self))
        bridge?.registerPluginInstance(ArtssStreamingProxyPlugin())
        installNavigationProxyIfNeeded()
    }

    override open func viewDidLoad() {
        super.viewDidLoad()
        applySurfaceTheme(dark: isDarkTheme)
        installNavigationProxyIfNeeded()
        installNativeMetalJogOverlays()
    }

    override open func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        jogHostA?.renderer?.setPaused(true)
        jogHostB?.renderer?.setPaused(true)
    }

    override open func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if let hostA = jogHostA {
            hostA.renderer?.setPaused(hostA.isHidden)
        }
        if let hostB = jogHostB {
            hostB.renderer?.setPaused(hostB.isHidden)
        }
    }

    // MARK: - Surface Theme (Pure White Light / Obsidian Dark)

    public func applySurfaceTheme(dark: Bool) {
        isDarkTheme = dark
        let bg = dark ? Self.obsidianColor : Self.pureWhiteColor
        overrideUserInterfaceStyle = dark ? .dark : .light
        view.isOpaque = true
        view.backgroundColor = bg
        view.window?.backgroundColor = bg
        view.window?.overrideUserInterfaceStyle = dark ? .dark : .light
        if let wv = webView {
            applySurface(to: wv, dark: dark)
        }
        jogHostA?.setDarkObsidianSurface(dark)
        jogHostB?.setDarkObsidianSurface(dark)
        tonearmA?.setDarkSurface(dark)
        tonearmB?.setDarkSurface(dark)
        setNeedsStatusBarAppearanceUpdate()
    }

    private func applySurface(to wv: WKWebView, dark: Bool) {
        let bg = dark ? Self.obsidianColor : Self.pureWhiteColor
        wv.overrideUserInterfaceStyle = dark ? .dark : .light
        wv.isOpaque = true
        wv.backgroundColor = bg
        wv.scrollView.isOpaque = true
        wv.scrollView.backgroundColor = bg
        wv.scrollView.bounces = false
        wv.scrollView.alwaysBounceVertical = false
        wv.scrollView.alwaysBounceHorizontal = false
    }

    // MARK: - Native Metal 4 / Metal 3 Jog Overlays (disabled at runtime — Web Canvas jog engine is active)

    private static let enableNativeJogOverlays = false

    private func installNativeMetalJogOverlays() {
        guard Self.enableNativeJogOverlays else { return }
        guard jogHostA == nil, jogHostB == nil else { return }

        let haptics = JogHapticsController.shared
        deckAPhysics.onMechanicalEvent = { event in
            haptics.handle(event)
        }
        deckBPhysics.onMechanicalEvent = { event in
            haptics.handle(event)
        }

        let hostA = MetalJogHostView(
            deckSide: .deckA,
            initialSelection: selectionA,
            physicsEngine: deckAPhysics,
            audioEngine: nil,
            coverTextureStore: .shared
        )
        hostA.isHidden = true
        hostA.isOpaque = true
        hostA.clipsToBounds = true
        hostA.setDarkObsidianSurface(isDarkTheme)
        hostA.setTelemetryObserver { [weak self] snapshot in
            self?.forwardNativeJogTelemetry(deck: "A", snapshot: snapshot)
        }

        let hostB = MetalJogHostView(
            deckSide: .deckB,
            initialSelection: selectionB,
            physicsEngine: deckBPhysics,
            audioEngine: nil,
            coverTextureStore: .shared
        )
        hostB.isHidden = true
        hostB.isOpaque = true
        hostB.clipsToBounds = true
        hostB.setDarkObsidianSurface(isDarkTheme)
        hostB.setTelemetryObserver { [weak self] snapshot in
            self?.forwardNativeJogTelemetry(deck: "B", snapshot: snapshot)
        }

        view.addSubview(hostA)
        view.addSubview(hostB)

        let armA = ArtssTonearmOverlayView(deckSide: .deckA)
        armA.isHidden = true
        armA.setDarkSurface(isDarkTheme)
        let armB = ArtssTonearmOverlayView(deckSide: .deckB)
        armB.isHidden = true
        armB.setDarkSurface(isDarkTheme)
        view.addSubview(armA)
        view.addSubview(armB)

        jogHostA = hostA
        jogHostB = hostB
        tonearmA = armA
        tonearmB = armB

        coverRevisionCancellable = DeckCoverTextureStore.shared.$coverRevision
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.jogHostA?.notifyCoverChanged()
                self?.jogHostB?.notifyCoverChanged()
            }
    }

    public func updateNativeJogLayout(
        rectA: CGRect?,
        visibleA: Bool,
        rectB: CGRect?,
        visibleB: Bool,
        darkSurface: Bool?
    ) {
        if let dark = darkSurface, dark != isDarkTheme {
            applySurfaceTheme(dark: dark)
        }
        let origin = webView?.frame.origin ?? .zero

        if let hostA = jogHostA {
            if visibleA, let r = rectA, r.width >= 40, r.height >= 40 {
                let side = floor(min(r.width, r.height))
                let dx = floor((r.width - side) * 0.5)
                let dy = floor((r.height - side) * 0.5)
                let target = CGRect(x: origin.x + r.origin.x + dx, y: origin.y + r.origin.y + dy, width: side, height: side)
                if hostA.frame != target {
                    hostA.frame = target
                }
                let radius = side * 0.5
                if hostA.layer.cornerRadius != radius {
                    hostA.layer.cornerRadius = radius
                    hostA.layer.masksToBounds = true
                }
                if hostA.isHidden {
                    hostA.isHidden = false
                    hostA.notifyCoverChanged()
                }
                if let armA = tonearmA {
                    if armA.frame != target {
                        armA.frame = target
                    }
                    if armA.isHidden {
                        armA.isHidden = false
                    }
                }
            } else {
                hostA.isHidden = true
                tonearmA?.isHidden = true
            }
        }

        if let hostB = jogHostB {
            if visibleB, let r = rectB, r.width >= 40, r.height >= 40 {
                let side = floor(min(r.width, r.height))
                let dx = floor((r.width - side) * 0.5)
                let dy = floor((r.height - side) * 0.5)
                let target = CGRect(x: origin.x + r.origin.x + dx, y: origin.y + r.origin.y + dy, width: side, height: side)
                if hostB.frame != target {
                    hostB.frame = target
                }
                let radius = side * 0.5
                if hostB.layer.cornerRadius != radius {
                    hostB.layer.cornerRadius = radius
                    hostB.layer.masksToBounds = true
                }
                if hostB.isHidden {
                    hostB.isHidden = false
                    hostB.notifyCoverChanged()
                }
                if let armB = tonearmB {
                    if armB.frame != target {
                        armB.frame = target
                    }
                    if armB.isHidden {
                        armB.isHidden = false
                    }
                }
            } else {
                hostB.isHidden = true
                tonearmB?.isHidden = true
            }
        }
    }

    public func syncNativeJogPlayback(
        deck: String,
        isPlaying: Bool,
        audioEnergy: Float,
        pitchDelta: Float,
        beatPhase: Float
    ) {
        let isDeckB = (deck == "B")
        let host = isDeckB ? jogHostB : jogHostA
        let arm = isDeckB ? tonearmB : tonearmA
        arm?.setEngaged(isPlaying, animated: true)
        host?.applyPlaybackTelemetry(
            isPlaying: isPlaying,
            audioEnergy: audioEnergy,
            pitchDelta: pitchDelta,
            beatPhase: beatPhase
        )
    }

    public func applyNativeJogSkin(deck: String, familyRaw: String, variant: Int) {
        let family: JogSkinFamily
        switch familyRaw {
        case "silverCarbon": family = .silverCarbon
        case "silkFlow": family = .silkFlow
        case "miniDiscCollector": family = .miniDiscCollector
        case "miniDiscObsidian": family = .miniDiscObsidian
        default: family = .miniDiscCollector
        }

        func buildSelection(for side: JogDeckSide) -> JogSkinSelection {
            switch family {
            case .silverCarbon:
                let v: SilverCarbonVariant = (variant == 1) ? .silverCarbonCrimson : (variant == 0 ? .silverCarbonCyan : (side == .deckB ? .silverCarbonCrimson : .silverCarbonCyan))
                return JogSkinSelection(family: .silverCarbon, silverCarbonVariant: v)
            case .silkFlow:
                let v: SilkFlowVariant = (variant == 1) ? .silkUltraviolet : .silkCrimson
                return JogSkinSelection(family: .silkFlow, silkVariant: v)
            case .miniDiscCollector:
                let clamped = UInt32(max(0, min(MiniDiscCollectorEdition.allCases.count - 1, variant)))
                let ed = MiniDiscCollectorEdition(rawValue: clamped) ?? .rubyCrimson
                return JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: ed)
            case .miniDiscObsidian:
                return JogSkinSelection(family: .miniDiscObsidian)
            }
        }

        if deck == "A" || deck == "BOTH" {
            selectionA = buildSelection(for: .deckA)
            jogHostA?.applySelection(selectionA)
        }
        if deck == "B" || deck == "BOTH" {
            selectionB = buildSelection(for: .deckB)
            jogHostB?.applySelection(selectionB)
        }
    }

    /// Loads a bundled gallery jog skin (e.g. `skins/gallery/skin-01.jpg`) or a custom `data:image/...`
    /// base64 photo into `DeckCoverTextureStore` so the native Metal 4/3 platter renders the exact selected
    /// artwork, or clears it when empty.
    public func applyNativeJogCustomAsset(deck: String, assetPath: String) {
        let trimmed = assetPath.trimmingCharacters(in: .whitespacesAndNewlines)

        let targets: [JogDeckSide]
        if deck == "A" {
            targets = [.deckA]
        } else if deck == "B" {
            targets = [.deckB]
        } else {
            targets = [.deckA, .deckB]
        }

        if trimmed.isEmpty {
            for side in targets {
                DeckCoverTextureStore.shared.clearCover(for: side)
            }
            jogHostA?.notifyCoverChanged()
            jogHostB?.notifyCoverChanged()
            return
        }

        let resolvedImage: UIImage?
        if trimmed.hasPrefix("data:image/"), let commaIndex = trimmed.firstIndex(of: ",") {
            let b64 = String(trimmed[trimmed.index(after: commaIndex)...])
            if let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) {
                resolvedImage = UIImage(data: data)
            } else {
                resolvedImage = nil
            }
        } else {
            let cleanPath = trimmed.hasPrefix("/") ? String(trimmed.dropFirst()) : trimmed
            if let publicRoot = Bundle.main.resourceURL?.appendingPathComponent("public", isDirectory: true) {
                let candidateURL = publicRoot.appendingPathComponent(cleanPath, isDirectory: false)
                if FileManager.default.fileExists(atPath: candidateURL.path) {
                    resolvedImage = UIImage(contentsOfFile: candidateURL.path)
                } else {
                    resolvedImage = nil
                }
            } else {
                resolvedImage = nil
            }
        }

        guard let image = resolvedImage else {
            return
        }

        for side in targets {
            DeckCoverTextureStore.shared.setCover(image, for: side)
        }
        jogHostA?.notifyCoverChanged()
        jogHostB?.notifyCoverChanged()
    }

    public func nativeJogStatusPayload() -> [String: Any] {
        [
            "available": true,
            "metal4": MetalBackendPreferences.supportsMetal4(device: MTLCreateSystemDefaultDevice()),
            "theme": isDarkTheme ? "obsidian" : "studio-light",
            "deckAFamily": selectionA.family.rawValue,
            "deckAVariant": selectionA.variantId,
            "deckBFamily": selectionB.family.rawValue,
            "deckBVariant": selectionB.variantId
        ]
    }

    private func forwardNativeJogTelemetry(deck: String, snapshot: JogPhysicsSnapshot) {
        let now = ProcessInfo.processInfo.systemUptime
        let isDeckB = (deck == "B")
        let prevTouch = isDeckB ? lastTouchStateB : lastTouchStateA
        let prevAngle = isDeckB ? lastRenderAngleB : lastRenderAngleA
        let prevTime = isDeckB ? lastEventTimeB : lastEventTimeA

        let touchingNow = snapshot.isTouching || snapshot.isScratching
        let touchChanged = (touchingNow != prevTouch)
        let activeBend = abs(snapshot.pitchDelta) > 0.0005

        guard touchChanged || touchingNow || activeBend else {
            if isDeckB { lastRenderAngleB = snapshot.renderAngle } else { lastRenderAngleA = snapshot.renderAngle }
            return
        }
        // Allow up to 120 Hz updates (~7 ms) during active scratch/touch/bend for zero-lag reverse scratch
        if !touchChanged && (now - prevTime) < 0.007 {
            return
        }

        let dt = prevTime > 0 ? min(max(now - prevTime, 0.004), 0.1) : 0.016
        let deltaAngle = snapshot.renderAngle - prevAngle
        if isDeckB {
            lastTouchStateB = touchingNow
            lastRenderAngleB = snapshot.renderAngle
            lastEventTimeB = now
        } else {
            lastTouchStateA = touchingNow
            lastRenderAngleA = snapshot.renderAngle
            lastEventTimeA = now
        }

        let zoneStr: String
        switch snapshot.activeZone {
        case .vinylScratch: zoneStr = "vinyl"
        case .pitchBendRim: zoneStr = "rim"
        case .none: zoneStr = "none"
        }

        let payload = String(
            format: "{\"deck\":\"%@\",\"isTouching\":%@,\"isScratching\":%@,\"zone\":\"%@\",\"angularVelocity\":%.5f,\"pitchDelta\":%.5f,\"deltaAngle\":%.6f,\"dt\":%.5f}",
            deck,
            snapshot.isTouching ? "true" : "false",
            snapshot.isScratching ? "true" : "false",
            zoneStr,
            snapshot.angularVelocity,
            snapshot.pitchDelta,
            deltaAngle,
            dt
        )
        DispatchQueue.main.async { [weak self] in
            self?.bridge?.triggerWindowJSEvent(eventName: "artssNativeJog", data: payload)
        }
    }

    private func installNavigationProxyIfNeeded() {
        guard let wv = webView else { return }
        if wv.navigationDelegate === navigationProxy { return }
        let existingDelegate = wv.navigationDelegate
        let proxy = ArtssWebNavigationProxy(forwardingTarget: existingDelegate) { [weak self] terminatedWebView in
            self?.recoverFromWebContentTermination(terminatedWebView)
        }
        navigationProxy = proxy
        wv.navigationDelegate = proxy
    }

    private func recoverFromWebContentTermination(_ wv: WKWebView) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let now = ProcessInfo.processInfo.systemUptime
            self.terminationTimestamps = self.terminationTimestamps.filter {
                now - $0 <= Self.recoveryWindowSeconds
            }
            guard self.terminationTimestamps.count < Self.maxRecoveriesPerWindow else {
                return
            }
            self.terminationTimestamps.append(now)
            self.jogHostA?.isHidden = true
            self.jogHostB?.isHidden = true
            self.tonearmA?.isHidden = true
            self.tonearmB?.isHidden = true
            self.applySurface(to: wv, dark: self.isDarkTheme)
            let request = URLRequest(url: Self.homeURL)
            wv.load(request)
        }
    }
}

/// Capacitor plugin bridging `DjReleaseUI` (WebView) with native Metal 4/3 `MetalJogHostView` overlays.
@objc(ArtssNativeJogPlugin)
public final class ArtssNativeJogPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArtssNativeJogPlugin"
    public let jsName = "ArtssNativeJog"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "updateLayout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncPlayback", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSkin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setCustomAsset", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTheme", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise)
    ]

    private weak var hostController: MainViewController?

    public init(controller: MainViewController) {
        self.hostController = controller
        super.init()
    }

    private static func parseRect(_ dict: [String: Any]?) -> (CGRect?, Bool) {
        guard let d = dict else { return (nil, false) }
        let visible = (d["visible"] as? Bool) ?? false
        guard let x = (d["x"] as? NSNumber)?.doubleValue,
              let y = (d["y"] as? NSNumber)?.doubleValue,
              let w = (d["width"] as? NSNumber)?.doubleValue,
              let h = (d["height"] as? NSNumber)?.doubleValue else {
            return (nil, false)
        }
        return (CGRect(x: x, y: y, width: w, height: h), visible)
    }

    @objc public func updateLayout(_ call: CAPPluginCall) {
        let decks = call.getObject("decks") as? [String: Any]
        let (rectA, visibleA) = Self.parseRect(decks?["A"] as? [String: Any])
        let (rectB, visibleB) = Self.parseRect(decks?["B"] as? [String: Any])
        let darkSurface = call.getBool("darkSurface")
        DispatchQueue.main.async { [weak self] in
            self?.hostController?.updateNativeJogLayout(
                rectA: rectA,
                visibleA: visibleA,
                rectB: rectB,
                visibleB: visibleB,
                darkSurface: darkSurface
            )
            call.resolve()
        }
    }

    @objc public func syncPlayback(_ call: CAPPluginCall) {
        let deck = call.getString("deck") ?? "A"
        let isPlaying = call.getBool("isPlaying") ?? false
        let audioEnergy = Float(call.getDouble("audioEnergy") ?? 0.0)
        let pitchDelta = Float(call.getDouble("pitchDelta") ?? 0.0)
        let beatPhase = Float(call.getDouble("beatPhase") ?? 0.0)
        DispatchQueue.main.async { [weak self] in
            self?.hostController?.syncNativeJogPlayback(
                deck: deck,
                isPlaying: isPlaying,
                audioEnergy: audioEnergy,
                pitchDelta: pitchDelta,
                beatPhase: beatPhase
            )
            call.resolve()
        }
    }

    @objc public func setSkin(_ call: CAPPluginCall) {
        let deck = call.getString("deck") ?? "BOTH"
        let family = call.getString("family") ?? "miniDiscCollector"
        let variant = call.getInt("variant") ?? 0
        DispatchQueue.main.async { [weak self] in
            self?.hostController?.applyNativeJogSkin(deck: deck, familyRaw: family, variant: variant)
            call.resolve()
        }
    }

    @objc public func setCustomAsset(_ call: CAPPluginCall) {
        let deck = call.getString("deck") ?? "BOTH"
        let assetPath = call.getString("assetPath") ?? ""
        DispatchQueue.main.async { [weak self] in
            self?.hostController?.applyNativeJogCustomAsset(deck: deck, assetPath: assetPath)
            call.resolve()
        }
    }

    @objc public func setTheme(_ call: CAPPluginCall) {
        let theme = call.getString("theme") ?? "studio-light"
        let isDark = (theme != "studio-light")
        DispatchQueue.main.async { [weak self] in
            self?.hostController?.applySurfaceTheme(dark: isDark)
            call.resolve()
        }
    }

    @objc public func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            let payload = self?.hostController?.nativeJogStatusPayload() ?? ["available": false]
            call.resolve(payload)
        }
    }
}

/// Ephemeral, bounded HTTPS proxy plugin so WKWebView can fetch Apple Music, Spotify,
/// SoundCloud, YouTube Music oEmbed metadata and audio previews without CORS errors.
@objc(ArtssStreamingProxyPlugin)
public final class ArtssStreamingProxyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArtssStreamingProxyPlugin"
    public let jsName = "ArtssStreamingProxy"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "fetchJson", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchAudioBase64", returnType: CAPPluginReturnPromise)
    ]

    private static let defaultMaxAudioBytes = 32 * 1024 * 1024
    private static let ephemeralSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 14.0
        cfg.timeoutIntervalForResource = 20.0
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg)
    }()

    private func buildRequest(from call: CAPPluginCall) -> URLRequest? {
        guard let rawUrl = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: rawUrl),
              url.scheme?.lowercased() == "https" else {
            return nil
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 14.0)
        request.httpMethod = "GET"
        request.setValue("ARTSS-DJ-iOS/2.0", forHTTPHeaderField: "User-Agent")
        if let headers = call.getObject("headers") as? [String: String] {
            for (k, v) in headers {
                request.setValue(v, forHTTPHeaderField: k)
            }
        }
        return request
    }

    @objc public func fetchJson(_ call: CAPPluginCall) {
        guard let request = buildRequest(from: call) else {
            call.reject("Invalid HTTPS URL")
            return
        }
        Self.ephemeralSession.dataTask(with: request) { data, response, error in
            if let error = error {
                call.reject(error.localizedDescription)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let body = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            call.resolve([
                "status": status,
                "body": body
            ])
        }.resume()
    }

    @objc public func fetchAudioBase64(_ call: CAPPluginCall) {
        guard let request = buildRequest(from: call) else {
            call.reject("Invalid HTTPS URL")
            return
        }
        let maxBytes = max(1024 * 1024, min(call.getInt("maxBytes") ?? Self.defaultMaxAudioBytes, Self.defaultMaxAudioBytes))
        Self.ephemeralSession.dataTask(with: request) { data, response, error in
            if let error = error {
                call.reject(error.localizedDescription)
                return
            }
            let http = response as? HTTPURLResponse
            let status = http?.statusCode ?? 0
            guard let bytes = data, !bytes.isEmpty else {
                call.reject("Empty audio stream response")
                return
            }
            if bytes.count > maxBytes {
                call.reject("Audio stream exceeds mobile memory limit")
                return
            }
            let mimeType = http?.mimeType ?? "audio/mp4"
            call.resolve([
                "status": status,
                "mimeType": mimeType,
                "dataBase64": bytes.base64EncodedString()
            ])
        }.resume()
    }
}

/// Non-interactive sibling UIView rendering the machined turntable tonearm and lower-left
/// strobe lamp over `MetalJogHostView` without attaching sublayers onto `CAMetalLayer`.
private final class ArtssTonearmOverlayView: UIView {
    private let deckSide: JogDeckSide
    private let strobeHousingLayer = CAShapeLayer()
    private let strobeLedLayer = CAShapeLayer()
    private let gimbalLayer = CAShapeLayer()
    private let pivotLayer = CALayer()
    private let armShadowLayer = CAShapeLayer()
    private let armLayer = CAShapeLayer()
    private let headshellLayer = CAShapeLayer()
    private let stylusLedLayer = CAShapeLayer()
    private var isEngaged: Bool = false
    private var isDarkSurface: Bool = false
    private var lastLayoutSize: CGSize = .zero

    init(deckSide: JogDeckSide) {
        self.deckSide = deckSide
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isOpaque = false
        backgroundColor = .clear

        armShadowLayer.lineCap = .round
        armShadowLayer.lineJoin = .round
        armShadowLayer.fillColor = UIColor.clear.cgColor

        armLayer.lineCap = .round
        armLayer.lineJoin = .round
        armLayer.fillColor = UIColor.clear.cgColor

        headshellLayer.lineCap = .butt
        headshellLayer.lineJoin = .round

        pivotLayer.addSublayer(armShadowLayer)
        pivotLayer.addSublayer(armLayer)
        pivotLayer.addSublayer(headshellLayer)
        pivotLayer.addSublayer(stylusLedLayer)

        layer.addSublayer(strobeHousingLayer)
        layer.addSublayer(strobeLedLayer)
        layer.addSublayer(gimbalLayer)
        layer.addSublayer(pivotLayer)
        updateAppearance()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let side = min(bounds.width, bounds.height)
        guard side >= 40, bounds.size != lastLayoutSize else { return }
        lastLayoutSize = bounds.size

        let scale = window?.screen.scale ?? (traitCollection.displayScale > 0 ? traitCollection.displayScale : 3.0)
        strobeHousingLayer.contentsScale = scale
        strobeLedLayer.contentsScale = scale
        gimbalLayer.contentsScale = scale
        armShadowLayer.contentsScale = scale
        armLayer.contentsScale = scale
        headshellLayer.contentsScale = scale
        stylusLedLayer.contentsScale = scale

        // Top-right turntable gimbal mount & lower-left strobe lamp button (photos 1-6)
        let pivot = CGPoint(x: bounds.width * 0.86, y: bounds.height * 0.14)
        let gimbalRadius = max(8.0, side * 0.062)
        let armLength = side * 0.56

        let strobeCenter = CGPoint(x: bounds.width * 0.14, y: bounds.height * 0.86)
        let strobeRadius = max(6.5, side * 0.052)

        CATransaction.begin()
        CATransaction.setDisableActions(true)

        strobeHousingLayer.frame = bounds
        strobeHousingLayer.path = UIBezierPath(
            arcCenter: strobeCenter,
            radius: strobeRadius,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        ).cgPath

        strobeLedLayer.frame = bounds
        strobeLedLayer.path = UIBezierPath(
            arcCenter: CGPoint(x: strobeCenter.x + strobeRadius * 0.28, y: strobeCenter.y - strobeRadius * 0.28),
            radius: max(2.2, strobeRadius * 0.28),
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        ).cgPath

        gimbalLayer.frame = bounds
        let gimbalPath = UIBezierPath(
            arcCenter: pivot,
            radius: gimbalRadius,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        )
        gimbalPath.append(UIBezierPath(
            arcCenter: pivot,
            radius: gimbalRadius * 0.44,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        ))
        gimbalLayer.path = gimbalPath.cgPath

        pivotLayer.bounds = CGRect(x: 0, y: 0, width: side, height: side)
        pivotLayer.anchorPoint = CGPoint(x: 0.5, y: 0.0)
        pivotLayer.position = pivot

        let armOrigin = CGPoint(x: side * 0.5, y: 0.0)
        let elbowPoint = CGPoint(x: side * 0.5 - armLength * 0.05, y: armLength * 0.58)
        let tipPoint = CGPoint(x: side * 0.5 - armLength * 0.26, y: armLength)

        let armPath = UIBezierPath()
        // Counterweight barrel behind pivot
        armPath.move(to: CGPoint(x: armOrigin.x, y: -gimbalRadius * 0.95))
        armPath.addLine(to: armOrigin)
        // Realistic curved S-tonearm tube
        armPath.addQuadCurve(to: elbowPoint, controlPoint: CGPoint(x: armOrigin.x + armLength * 0.08, y: armLength * 0.30))
        armPath.addLine(to: tipPoint)

        let tubeWidth = max(2.6, side * 0.017)
        armShadowLayer.path = armPath.cgPath
        armShadowLayer.lineWidth = tubeWidth + 2.4
        armLayer.path = armPath.cgPath
        armLayer.lineWidth = tubeWidth

        // Angled matte-black DJ headshell / cartridge
        let headDir = CGPoint(x: tipPoint.x - elbowPoint.x, y: tipPoint.y - elbowPoint.y)
        let headLen = max(1.0, hypot(headDir.x, headDir.y))
        let ux = headDir.x / headLen
        let uy = headDir.y / headLen
        let hsEnd = CGPoint(
            x: tipPoint.x + ux * (side * 0.085),
            y: tipPoint.y + uy * (side * 0.085)
        )
        let hsPath = UIBezierPath()
        hsPath.move(to: tipPoint)
        hsPath.addLine(to: hsEnd)
        headshellLayer.path = hsPath.cgPath
        headshellLayer.lineWidth = max(5.4, side * 0.036)

        // Glowing stylus tip LED
        let ledRadius = max(2.2, side * 0.014)
        stylusLedLayer.path = UIBezierPath(
            arcCenter: hsEnd,
            radius: ledRadius,
            startAngle: 0,
            endAngle: .pi * 2.0,
            clockwise: true
        ).cgPath

        let targetAngle: CGFloat = isEngaged ? 0.30 : 0.04
        pivotLayer.transform = CATransform3DMakeRotation(targetAngle, 0, 0, 1)
        CATransaction.commit()
    }

    func setDarkSurface(_ dark: Bool) {
        isDarkSurface = dark
        updateAppearance()
    }

    func setEngaged(_ engaged: Bool, animated: Bool) {
        guard engaged != isEngaged else { return }
        isEngaged = engaged
        let fromAngle: CGFloat = engaged ? 0.04 : 0.30
        let toAngle: CGFloat = engaged ? 0.30 : 0.04
        if animated {
            let anim = CABasicAnimation(keyPath: "transform.rotation.z")
            anim.fromValue = fromAngle
            anim.toValue = toAngle
            anim.duration = 0.32
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            pivotLayer.add(anim, forKey: "tonearmPivot")
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pivotLayer.transform = CATransform3DMakeRotation(toAngle, 0, 0, 1)
        CATransaction.commit()
        updateAppearance()
    }

    private func updateAppearance() {
        let armMetal = isDarkSurface
            ? UIColor(red: 0.78, green: 0.81, blue: 0.86, alpha: 0.98)
            : UIColor(red: 0.24, green: 0.26, blue: 0.31, alpha: 0.94)
        let armBacking = isDarkSurface
            ? UIColor(red: 0.04, green: 0.05, blue: 0.06, alpha: 0.82)
            : UIColor(red: 0.0, green: 0.0, blue: 0.0, alpha: 0.16)
        let gimbalFill = isDarkSurface
            ? UIColor(red: 0.11, green: 0.12, blue: 0.15, alpha: 0.98)
            : UIColor(red: 0.92, green: 0.93, blue: 0.95, alpha: 0.96)
        let gimbalStroke = isDarkSurface
            ? UIColor(red: 0.44, green: 0.47, blue: 0.53, alpha: 0.95)
            : UIColor(red: 0.30, green: 0.32, blue: 0.36, alpha: 0.92)
        let headshellColor = isDarkSurface
            ? UIColor(red: 0.13, green: 0.14, blue: 0.17, alpha: 0.98)
            : UIColor(red: 0.16, green: 0.18, blue: 0.22, alpha: 0.96)
        let stylusColor = UIColor(red: 1.0, green: 0.16, blue: 0.28, alpha: isEngaged ? 1.0 : 0.48)
        let strobeGlow = (deckSide == .deckB)
            ? UIColor(red: 1.0, green: 0.18, blue: 0.28, alpha: isEngaged ? 0.95 : 0.45)
            : UIColor(red: 1.0, green: 0.18, blue: 0.28, alpha: isEngaged ? 0.95 : 0.45)

        strobeHousingLayer.fillColor = gimbalFill.cgColor
        strobeHousingLayer.strokeColor = gimbalStroke.cgColor
        strobeHousingLayer.lineWidth = 1.25
        strobeLedLayer.fillColor = strobeGlow.cgColor

        gimbalLayer.fillColor = gimbalFill.cgColor
        gimbalLayer.strokeColor = gimbalStroke.cgColor
        gimbalLayer.lineWidth = 1.4
        armShadowLayer.strokeColor = armBacking.cgColor
        armLayer.strokeColor = armMetal.cgColor
        headshellLayer.strokeColor = headshellColor.cgColor
        stylusLedLayer.fillColor = stylusColor.cgColor
    }
}

