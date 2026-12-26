import UIKit
import WebKit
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

/// Legacy Capacitor bridge controller preserved for staged migration.
/// Enforces opaque Pure White `#FFFFFF` compositing, Light Mode, local plugin
/// registration, and WebContent process recovery.
open class MainViewController: CAPBridgeViewController {
    private static let pureWhiteColor = UIColor.white
    private static let maxRecoveriesPerWindow = 3
    private static let recoveryWindowSeconds: TimeInterval = 30.0
    private static let homeURL = URL(string: "capacitor://localhost/")!

    private var navigationProxy: ArtssWebNavigationProxy?
    private var terminationTimestamps: [TimeInterval] = []

    override open var preferredStatusBarStyle: UIStatusBarStyle {
        .darkContent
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
        installNavigationProxyIfNeeded()
    }

    override open func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .light
        view.isOpaque = true
        view.backgroundColor = Self.pureWhiteColor
        if let wv = webView {
            applyPureWhiteSurface(to: wv)
        }
        installNavigationProxyIfNeeded()
    }

    private func applyPureWhiteSurface(to wv: WKWebView) {
        wv.overrideUserInterfaceStyle = .light
        wv.isOpaque = true
        wv.backgroundColor = Self.pureWhiteColor
        wv.scrollView.isOpaque = true
        wv.scrollView.backgroundColor = Self.pureWhiteColor
        wv.scrollView.bounces = false
        wv.scrollView.alwaysBounceVertical = false
        wv.scrollView.alwaysBounceHorizontal = false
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
                // Guard against infinite crash-restart loop
                return
            }
            self.terminationTimestamps.append(now)
            self.applyPureWhiteSurface(to: wv)
            let request = URLRequest(url: Self.homeURL)
            wv.load(request)
        }
    }
}
