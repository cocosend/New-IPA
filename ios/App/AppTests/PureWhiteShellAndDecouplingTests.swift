import SwiftUI
import UIKit
import XCTest
@testable import App

/// Stage 6 — Suite 3: Pixel-level Pure White (`#FFFFFF`) audit under forced Light & Dark traits,
/// zero `UIVisualEffectView` verification, zero jog leakage in `AppShellThemePreview`,
/// and strict `AppShellTheme` <-> `JogSkin` decoupling.
@MainActor
final class PureWhiteShellAndDecouplingTests: XCTestCase {

    // MARK: - 1. Pure White (#FFFFFF) Pixel Audit Under Forced Light & Dark Mode

    func testStudioShellRemainsPureWhiteUnderLightAndForcedDarkTraits() throws {
        let hostController = PureWhiteShellHostingController()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        AppShellAppearance.enforcePureWhiteWindow(window)
        window.rootViewController = hostController
        window.makeKeyAndVisible()
        hostController.view.frame = window.bounds
        hostController.view.setNeedsLayout()
        hostController.view.layoutIfNeeded()

        // 1a. Light Mode verification
        XCTAssertEqual(window.overrideUserInterfaceStyle, .light)
        XCTAssertEqual(hostController.overrideUserInterfaceStyle, .light)
        assertCanvasMarginsPureWhite(in: hostController.view, context: "StudioShell [Light]")

        // 1b. Force Dark trait on a parent container and verify PureWhiteShellHostingController locks .light
        window.rootViewController = nil
        let darkParent = UIViewController()
        darkParent.overrideUserInterfaceStyle = .dark
        darkParent.view.frame = window.bounds
        darkParent.addChild(hostController)
        darkParent.view.addSubview(hostController.view)
        hostController.view.frame = darkParent.view.bounds
        hostController.didMove(toParent: darkParent)
        window.rootViewController = darkParent
        darkParent.view.setNeedsLayout()
        darkParent.view.layoutIfNeeded()
        hostController.view.setNeedsLayout()
        hostController.view.layoutIfNeeded()

        XCTAssertEqual(hostController.overrideUserInterfaceStyle, .light, "Host controller must remain locked to .light even inside a .dark parent")
        XCTAssertEqual(hostController.traitCollection.userInterfaceStyle, .light, "Resolved traitCollection must stay .light")
        assertCanvasMarginsPureWhite(in: hostController.view, context: "StudioShell [Forced Dark Parent]")

        // 1c. Zero UIVisualEffectView across entire root hierarchy
        let visualEffects = findViews(ofType: UIVisualEffectView.self, in: hostController.view)
        XCTAssertEqual(visualEffects.count, 0, "Pure White shell must contain 0 UIVisualEffectView instances")
    }

    func testPersonalizationSheetHasPureWhiteCanvasAndZeroVisualEffects() {
        let suiteName = "com.artss.tests.personalization"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)

        let shellStore = AppShellThemeStore(userDefaults: defaults)
        let jogStore = JogSkinSelectionStore(userDefaults: defaults)
        let sheetView = AppShellPersonalizationView(
            shellThemeStore: shellStore,
            jogSkinStore: jogStore,
            initialSection: .shell,
            buildFingerprint: .current,
            onDismiss: {}
        )
        let hosting = UIHostingController(rootView: sheetView)
        hosting.overrideUserInterfaceStyle = .light
        hosting.view.backgroundColor = .white
        hosting.view.isOpaque = true
        let sheetWindow = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        AppShellAppearance.enforcePureWhiteWindow(sheetWindow)
        sheetWindow.rootViewController = hosting
        sheetWindow.makeKeyAndVisible()
        hosting.view.frame = sheetWindow.bounds
        hosting.view.setNeedsLayout()
        hosting.view.layoutIfNeeded()

        let visualEffects = findViews(ofType: UIVisualEffectView.self, in: hosting.view)
        XCTAssertEqual(visualEffects.count, 0, "Personalization sheet must contain 0 UIVisualEffectView instances")
        assertCanvasMarginsPureWhite(in: hosting.view, context: "AppShellPersonalizationView")
    }

    // MARK: - 2. AppShellThemePreview Zero-Jog Audit & Pure White Variants Only

    func testAppShellThemePreviewContainsZeroJogsAndOnlyPureWhiteVariants() {
        XCTAssertEqual(AppShellDesignTokens.canvasPrimaryHex, "#FFFFFF")
        XCTAssertFalse(AppShellThemeVariant.allCases.isEmpty)

        for variant in AppShellThemeVariant.allCases {
            // Confirm variant declares strictly #FFFFFF studio identity
            XCTAssertTrue(
                variant.subtitle.contains("#FFFFFF"),
                "Every AppShellThemeVariant must be pure white (#FFFFFF): \(variant)"
            )

            let hosting = UIHostingController(
                rootView: AppShellThemePreview(variant: variant, isSelected: true)
                    .frame(width: 340, height: 180)
                    .background(Color.white)
            )
            hosting.overrideUserInterfaceStyle = .light
            hosting.view.frame = CGRect(x: 0, y: 0, width: 340, height: 180)
            hosting.view.setNeedsLayout()
            hosting.view.layoutIfNeeded()

            let metalJogs = findViews(ofType: MetalJogSurfaceView.self, in: hosting.view)
            let touchJogs = findViews(ofType: HighPrecisionJogTouchView.self, in: hosting.view)
            let effects = findViews(ofType: UIVisualEffectView.self, in: hosting.view)

            XCTAssertEqual(metalJogs.count, 0, "AppShellThemePreview must contain 0 MetalJogSurfaceView instances")
            XCTAssertEqual(touchJogs.count, 0, "AppShellThemePreview must contain 0 HighPrecisionJogTouchView instances")
            XCTAssertEqual(effects.count, 0, "AppShellThemePreview must contain 0 UIVisualEffectView instances")
        }
    }

    // MARK: - 3. Catalog Count (4 Families, 8 MiniDisc Collector Editions) & Strict Decoupling

    func testCatalogCountsAndStrictShellVsJogDecoupling() {
        XCTAssertEqual(JogSkinCatalog.allFamilies.count, 4, "Catalog must contain strictly 4 canonical jog families")
        XCTAssertEqual(
            JogSkinCatalog.allFamilies,
            [.silverCarbon, .silkFlow, .miniDiscCollector, .miniDiscObsidian],
            "Catalog must expose strictly silverCarbon, silkFlow, miniDiscCollector, and miniDiscObsidian"
        )
        XCTAssertEqual(MiniDiscCollectorEdition.allCases.count, 8, "MiniDiscCollector must expose strictly 8 editions")
        XCTAssertEqual(
            MiniDiscCollectorEdition.allCases,
            [
                .crystalFrost,
                .goldPro,
                .deepCobalt,
                .ultraviolet74,
                .cyberCyan,
                .acidEmerald,
                .solarTangerine,
                .rubyCrimson,
            ],
            "MiniDiscCollectorEdition must match all 8 canonical Part 1 editions"
        )

        let suiteName = "com.artss.tests.decoupling"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)

        let shellStore = AppShellThemeStore(userDefaults: defaults)
        let jogStore = JogSkinSelectionStore(userDefaults: defaults)

        shellStore.select(.pureWhiteTechnicalGrid)
        let lockedShellVariant = shellStore.activeVariant

        // Cycle every jog family & all 8 MiniDiscCollector editions across all scopes
        for scope in JogSkinTargetScope.allCases {
            jogStore.targetScope = scope
            for family in JogSkinCatalog.allFamilies {
                jogStore.selectFamily(family)
                XCTAssertEqual(shellStore.activeVariant, lockedShellVariant, "Changing JogSkin family must NEVER mutate AppShellThemeStore")
                XCTAssertEqual(AppShellDesignTokens.canvasPrimaryHex, "#FFFFFF")
            }
            for edition in MiniDiscCollectorEdition.allCases {
                jogStore.selectMiniDiscCollectorEdition(edition)
                XCTAssertEqual(shellStore.activeVariant, lockedShellVariant, "Changing MiniDiscCollector edition must NEVER mutate AppShellThemeStore")
            }
        }
    }

    func testZeroAutomotiveSpeedometerTokensAcrossCatalogAndUI() {
        // Construct legacy automotive cluster patterns dynamically so test source itself holds zero forbidden literals.
        let forbiddenTokens: [String] = [
            ["km", "h"].joined(separator: "/"),
            ["1", "min"].joined(separator: "/"),
            ["1", "min x 1000"].joined(separator: "/"),
            ["ECO", "PRO"].joined(separator: " "),
            ["SP", "ORT"].joined(),
        ]

        var auditedStrings: [String] = []
        for family in JogSkinCatalog.allFamilies {
            auditedStrings.append(contentsOf: [
                family.title,
                family.summary,
                family.badgeText,
                family.metalFragmentFunctionName,
                family.metalBakeFunctionName,
            ])
        }
        for variant in SilverCarbonVariant.allCases {
            auditedStrings.append(contentsOf: [variant.title, variant.subtitle])
            auditedStrings.append(JogSkinSelection(family: .silverCarbon, silverCarbonVariant: variant).displayName)
        }
        for variant in SilkFlowVariant.allCases {
            auditedStrings.append(contentsOf: [variant.title, variant.subtitle])
            auditedStrings.append(JogSkinSelection(family: .silkFlow, silkVariant: variant).displayName)
        }
        for edition in MiniDiscCollectorEdition.allCases {
            auditedStrings.append(contentsOf: [edition.title, edition.swatchHexP3])
            auditedStrings.append(JogSkinSelection(family: .miniDiscCollector, miniDiscEdition: edition).displayName)
        }
        auditedStrings.append(JogSkinSelection(family: .miniDiscObsidian).displayName)

        for shellVariant in AppShellThemeVariant.allCases {
            auditedStrings.append(contentsOf: [shellVariant.displayName, shellVariant.subtitle, shellVariant.rawValue])
        }
        for mode in PerformancePadMode.allCases {
            auditedStrings.append(mode.rawValue)
        }
        for macro in PerformanceMacroAction.allCases {
            auditedStrings.append(macro.title)
        }
        for spec in AutoLoopPadSpec.all {
            auditedStrings.append(spec.label)
        }
        for spec in BeatJumpPadSpec.all {
            auditedStrings.append(spec.label)
        }
        for tint in DeckCoverTintMode.allCases {
            auditedStrings.append(tint.title)
        }

        // Also inspect live UIKit/SwiftUI view hierarchies for any rendered labels or accessibility strings.
        let hostController = PureWhiteShellHostingController()
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        AppShellAppearance.enforcePureWhiteWindow(window)
        window.rootViewController = hostController
        window.makeKeyAndVisible()
        hostController.view.frame = window.bounds
        hostController.view.setNeedsLayout()
        hostController.view.layoutIfNeeded()
        auditedStrings.append(contentsOf: collectVisibleStrings(in: hostController.view))

        let suiteName = "com.artss.tests.zeroAutoTokens"
        let defaults = UserDefaults(suiteName: suiteName) ?? .standard
        defaults.removePersistentDomain(forName: suiteName)
        let sheetHost = UIHostingController(
            rootView: AppShellPersonalizationView(
                shellThemeStore: AppShellThemeStore(userDefaults: defaults),
                jogSkinStore: JogSkinSelectionStore(userDefaults: defaults),
                initialSection: .jog,
                buildFingerprint: .current,
                onDismiss: {}
            )
        )
        sheetHost.overrideUserInterfaceStyle = .light
        sheetHost.view.frame = window.bounds
        sheetHost.view.setNeedsLayout()
        sheetHost.view.layoutIfNeeded()
        auditedStrings.append(contentsOf: collectVisibleStrings(in: sheetHost.view))

        XCTAssertGreaterThan(auditedStrings.count, 40, "Expected comprehensive set of UI and catalog strings to audit")

        for candidate in auditedStrings {
            let lowered = candidate.lowercased()
            for token in forbiddenTokens {
                XCTAssertFalse(
                    lowered.contains(token.lowercased()),
                    "Forbidden automotive speedometer token '\(token)' leaked into UI/catalog string: '\(candidate)'"
                )
            }
        }
    }

    // MARK: - 4. iPad Pro (.regular) Console & Tactile Performance Pads Pure White Audit

    func testIPadRegularLayoutAndPerformancePadsStayPureWhite() {
        XCTAssertEqual(PerformancePadMode.allCases.count, 4, "Performance Pads must expose strictly 4 canonical modes")
        XCTAssertEqual(
            PerformancePadMode.allCases,
            [.hotCue, .autoLoop, .beatJump, .fxMacro],
            "Performance Pads must expose .hotCue, .autoLoop, .beatJump, and .fxMacro"
        )
        XCTAssertEqual(AutoLoopPadSpec.all.count, 8, "Auto Loop bank must expose strictly 8 pads (1/8..8B + EXIT)")
        XCTAssertEqual(BeatJumpPadSpec.all.count, 8, "Beat Jump bank must expose strictly 8 pads (-8B..+8B)")
        XCTAssertEqual(PerformanceMacroAction.allCases.count, 8, "FX/Macro bank must expose strictly 8 pads")
        XCTAssertEqual(AppShellDesignTokens.canvasPrimaryHex, "#FFFFFF")
        XCTAssertEqual(AppShellDesignTokens.surfacePressedHex, "#F2F2F7")

        let hostController = PureWhiteShellHostingController()
        let ipadBounds = CGRect(x: 0, y: 0, width: 1024, height: 768)
        let window = UIWindow(frame: ipadBounds)
        AppShellAppearance.enforcePureWhiteWindow(window)

        let regularParent = UIViewController()
        regularParent.overrideUserInterfaceStyle = .light
        regularParent.view.backgroundColor = .white
        regularParent.view.frame = ipadBounds
        regularParent.addChild(hostController)
        regularParent.view.addSubview(hostController.view)
        hostController.view.frame = ipadBounds
        regularParent.setOverrideTraitCollection(
            UITraitCollection(horizontalSizeClass: .regular),
            forChild: hostController
        )
        hostController.didMove(toParent: regularParent)

        window.rootViewController = regularParent
        window.makeKeyAndVisible()
        regularParent.view.setNeedsLayout()
        regularParent.view.layoutIfNeeded()
        hostController.view.setNeedsLayout()
        hostController.view.layoutIfNeeded()

        XCTAssertEqual(hostController.overrideUserInterfaceStyle, .light)
        XCTAssertEqual(hostController.traitCollection.horizontalSizeClass, .regular)
        assertCanvasMarginsPureWhite(in: hostController.view, context: "StudioShell iPad .regular [Light]")
        XCTAssertEqual(
            findViews(ofType: UIVisualEffectView.self, in: hostController.view).count,
            0,
            "iPad .regular console must contain 0 UIVisualEffectView instances"
        )

        // Force Dark Mode on parent container and verify iPad .regular layout stays locked to Pure White #FFFFFF
        regularParent.overrideUserInterfaceStyle = .dark
        regularParent.view.setNeedsLayout()
        regularParent.view.layoutIfNeeded()
        hostController.view.setNeedsLayout()
        hostController.view.layoutIfNeeded()

        XCTAssertEqual(hostController.overrideUserInterfaceStyle, .light)
        XCTAssertEqual(hostController.traitCollection.userInterfaceStyle, .light)
        assertCanvasMarginsPureWhite(in: hostController.view, context: "StudioShell iPad .regular [Forced Dark Parent]")
        XCTAssertEqual(
            findViews(ofType: UIVisualEffectView.self, in: hostController.view).count,
            0,
            "iPad .regular console under forced dark parent must contain 0 UIVisualEffectView instances"
        )

        // Verify standalone PerformancePadBankView across all 4 modes (both iPad regular & compact heights) has 0 UIVisualEffectView
        for mode in PerformancePadMode.allCases {
            for compactHeight in [false, true] {
                var state = DeckPerformancePadState()
                state.mode = mode
                state.hotCues[0] = 44_100.0
                state.activeLoopIndex = 3
                let bankView = PerformancePadBankView(
                    deckSide: .deckA,
                    state: state,
                    compactHeight: compactHeight,
                    onSelectMode: { _ in },
                    onHotCueTap: { _ in },
                    onHotCueClear: { _ in },
                    onAutoLoopTap: { _ in },
                    onBeatJumpTap: { _ in },
                    onMacroTap: { _ in }
                )
                .frame(width: 360, height: compactHeight ? 136 : 180)
                .background(Color.white)

                let hosting = UIHostingController(rootView: bankView)
                hosting.overrideUserInterfaceStyle = .light
                hosting.view.backgroundColor = .white
                hosting.view.isOpaque = true
                hosting.view.frame = CGRect(x: 0, y: 0, width: 360, height: compactHeight ? 136 : 180)
                hosting.view.setNeedsLayout()
                hosting.view.layoutIfNeeded()

                XCTAssertEqual(
                    findViews(ofType: UIVisualEffectView.self, in: hosting.view).count,
                    0,
                    "PerformancePadBankView(\(mode.rawValue), compact=\(compactHeight)) must contain 0 UIVisualEffectView instances"
                )
                assertCanvasMarginsPureWhite(
                    in: hosting.view,
                    context: "PerformancePadBankView [\(mode.rawValue), compact=\(compactHeight)]"
                )
            }
        }
    }

    // MARK: - Pixel Sampling & View Tree Helpers

    private func assertCanvasMarginsPureWhite(in view: UIView, context: String) {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1.0
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: view.bounds.size, format: format)
        let image = renderer.image { ctx in
            UIColor.white.setFill()
            ctx.fill(view.bounds)
            if !view.drawHierarchy(in: view.bounds, afterScreenUpdates: true) {
                view.layer.render(in: ctx.cgContext)
            }
        }

        guard let cgImage = image.cgImage else {
            XCTFail("Failed to capture CGImage snapshot for \(context)")
            return
        }

        let width = cgImage.width
        let height = cgImage.height
        let bytesPerRow = width * 4
        var rgba = [UInt8](repeating: 0, count: height * bytesPerRow)

        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let bitmapCtx = CGContext(
                  data: &rgba,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: bytesPerRow,
                  space: colorSpace,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else {
            XCTFail("Failed to allocate RGBA bitmap context for \(context)")
            return
        }

        bitmapCtx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))

        // Sample top-left, top-right, bottom-left, bottom-right studio margin pixels
        let samplePoints: [(Int, Int)] = [
            (2, 2),
            (max(width - 3, 0), 2),
            (2, max(height - 3, 0)),
            (max(width - 3, 0), max(height - 3, 0)),
        ]

        for (px, py) in samplePoints {
            let offset = py * bytesPerRow + px * 4
            let r = rgba[offset]
            let g = rgba[offset + 1]
            let b = rgba[offset + 2]
            XCTAssertGreaterThanOrEqual(r, 254, "\(context) background R=\(r) deviated from pure white (255) at (\(px),\(py))")
            XCTAssertGreaterThanOrEqual(g, 254, "\(context) background G=\(g) deviated from pure white (255) at (\(px),\(py))")
            XCTAssertGreaterThanOrEqual(b, 254, "\(context) background B=\(b) deviated from pure white (255) at (\(px),\(py))")
        }
    }

    private func findViews<T: UIView>(ofType type: T.Type, in root: UIView) -> [T] {
        var matches: [T] = []
        if let typed = root as? T {
            matches.append(typed)
        }
        for subview in root.subviews {
            matches.append(contentsOf: findViews(ofType: type, in: subview))
        }
        return matches
    }

    private func collectVisibleStrings(in root: UIView) -> [String] {
        var collected: [String] = []
        if let label = root as? UILabel, let text = label.text, !text.isEmpty {
            collected.append(text)
        }
        if let button = root as? UIButton, let title = button.currentTitle, !title.isEmpty {
            collected.append(title)
        }
        if let accessibilityLabel = root.accessibilityLabel, !accessibilityLabel.isEmpty {
            collected.append(accessibilityLabel)
        }
        for subview in root.subviews {
            collected.append(contentsOf: collectVisibleStrings(in: subview))
        }
        return collected
    }

    func testV3CleanArchitectureAnd8VinylSkins() {
        let vm = ArtssV3PresentationViewModel(container: .shared)
        let skins = ArtssV3VinylSkinId.allCases
        XCTAssertEqual(skins.count, 8, "ARTSS DJ v3.0.0 must expose all 8 selectable vinyl & deck skins")
        XCTAssertEqual(VinylSkinPipelineV3.allV3Specs.count, 8)

        for skin in skins {
            vm.selectSkin(skin, for: .deckA)
            XCTAssertEqual(vm.deckAState.vinylSkin, skin)
            let spec = VinylSkinPipelineV3.spec(for: skin)
            XCTAssertEqual(spec.id, skin)
        }

        vm.updateCrossfader(0.25)
        XCTAssertEqual(vm.mixerState.crossfaderPosition, 0.25, accuracy: 0.001)
        vm.updatePhase(beatPosA: 8.02, beatPosB: 8.00)
        XCTAssertTrue(vm.phaseState.isPhaseLocked)
    }

    func testV4All14VinylSkinsControlsAndCarousels() {
        XCTAssertEqual(ArtssV4VinylSkinId.allCases.count, 14)
        XCTAssertEqual(VinylSkinPipelineV4.allV4Skins.count, 14)
        XCTAssertEqual(ArtssV4CarouselKind.allCases.count, 3)

        var rocker = PrecisionPitchRockerModel(normalizedPitch: 0.5, rangePercent: .wide16, masterTempoEnabled: true)
        XCTAssertEqual(rocker.effectivePercent, 8.0, accuracy: 0.001)
        rocker.rangePercent = .ultra50
        XCTAssertEqual(rocker.effectivePercent, 25.0, accuracy: 0.001)

        let xf = ProCrossfaderModel(position: 0.2, curve: .sharpScratch, hamsterReverse: true)
        XCTAssertEqual(xf.effectivePosition, 0.8, accuracy: 0.001)

        let carousel = ArtssV4CarouselState(activeKind: .vinylSkins, selectedSkinIndex: 13, selectedFxIndex: 2)
        XCTAssertEqual(carousel.selectedSkinIndex, 13)
    }

    func testV41ViewportBoundsAppIconAndBuildPassport() {
        let fp = BuildFingerprint(infoDictionary: [
            "CFBundleShortVersionString": "4.1.0",
            "CFBundleVersion": "20270102020000",
            "AppBuildFingerprint": "20270102020000-09d0edd-deadbeef",
            "CFBundleIdentifier": "com.artss.djcreator",
        ])
        XCTAssertEqual(fp.shortVersion, "4.1.0")
        XCTAssertEqual(fp.shortCommitSha, "09d0edd")
        XCTAssertTrue(fp.formattedExactBadge.contains("ARTSS DJ v4.1.0"))
        XCTAssertTrue(fp.formattedExactBadge.contains("#09d0edd"))
        XCTAssertEqual(fp.formattedCompactPill, "v4.1.0 · #09d0edd")

        // Verify strict viewport bounds on 390x844, 844x390, and 375x667
        let sizes = [
            CGSize(width: 390, height: 844),
            CGSize(width: 844, height: 390),
            CGSize(width: 375, height: 667),
        ]
        for sz in sizes {
            let host = PureWhiteShellHostingController()
            let win = UIWindow(frame: CGRect(origin: .zero, size: sz))
            AppShellAppearance.enforcePureWhiteWindow(win)
            win.rootViewController = host
            win.makeKeyAndVisible()
            host.view.frame = win.bounds
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertEqual(host.view.bounds.size, sz)
            XCTAssertEqual(findViews(ofType: UIVisualEffectView.self, in: host.view).count, 0)
        }
    }

    func testV42LandscapeOrientationCleanArchitectureAndBuildPassport() {
        // 1. iPhone & iPad Info.plist orientation invariants
        let orientations = Bundle.main.infoDictionary?["UISupportedInterfaceOrientations"] as? [String] ?? []
        XCTAssertTrue(orientations.contains("UIInterfaceOrientationPortrait"), "Portrait must be supported")
        XCTAssertTrue(orientations.contains("UIInterfaceOrientationLandscapeLeft"), "iPhone LandscapeLeft must be supported")
        XCTAssertTrue(orientations.contains("UIInterfaceOrientationLandscapeRight"), "iPhone LandscapeRight must be supported")

        // 2. MainViewController autorotation + lock toggle
        let mvc = MainViewController()
        XCTAssertTrue(mvc.shouldAutorotate)
        XCTAssertTrue(mvc.supportedInterfaceOrientations.contains(.portrait))
        XCTAssertTrue(mvc.supportedInterfaceOrientations.contains(.landscapeLeft))
        XCTAssertTrue(mvc.supportedInterfaceOrientations.contains(.landscapeRight))
        mvc.setRotationLock(true)
        XCTAssertFalse(mvc.shouldAutorotate)
        XCTAssertEqual(mvc.supportedInterfaceOrientations, .portrait)
        mvc.setRotationLock(false)
        XCTAssertTrue(mvc.shouldAutorotate)

        // 3. Clean Architecture v4.2.0 DI Container coordinators & telemetry slices
        let di = StudioDIContainer.shared
        XCTAssertEqual(di.deckOrchestrator.stateA, .stopped)
        XCTAssertEqual(di.deckOrchestrator.stateB, .stopped)
        XCTAssertFalse(di.mixerFxCoordinator.holdLatched)
        XCTAssertGreaterThan(di.automixCoordinator.activeBars, 0)
        XCTAssertFalse(di.themeSkinStore.activeConsoleThemeId.isEmpty)
        XCTAssertEqual(di.meterSlice.peakA, 0.0, accuracy: 0.0001)
        XCTAssertEqual(di.waveformSlice.playheadSecA, 0.0, accuracy: 0.0001)

        // 4. Exact v4.2.0 Build Passport formatting
        let fp = BuildFingerprint(infoDictionary: [
            "CFBundleShortVersionString": "4.2.0",
            "CFBundleVersion": "20270102120000",
            "AppBuildFingerprint": "20270102120000-abcdef1-12345678",
            "CFBundleIdentifier": "com.artss.djcreator",
        ])
        XCTAssertEqual(fp.shortVersion, "4.2.0")
        XCTAssertEqual(fp.shortCommitSha, "abcdef1")
        XCTAssertTrue(fp.formattedExactBadge.contains("ARTSS DJ v4.2.0 · Build 20270102120000 · #abcdef1"))
        XCTAssertEqual(fp.formattedCompactPill, "v4.2.0 · #abcdef1")

        // 5. Custom ARTSS DJ / iDJARTSS brand logo asset & zero UIVisualEffectView on 390x844, 844x390, 375x667
        XCTAssertNotNil(UIImage(named: "ArtssBrandLogo"), "ArtssBrandLogo asset must be bundled in App target")
        for sz in [CGSize(width: 390, height: 844), CGSize(width: 844, height: 390), CGSize(width: 375, height: 667)] {
            let host = PureWhiteShellHostingController()
            let win = UIWindow(frame: CGRect(origin: .zero, size: sz))
            AppShellAppearance.enforcePureWhiteWindow(win)
            win.rootViewController = host
            win.makeKeyAndVisible()
            host.view.frame = win.bounds
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertEqual(host.view.bounds.size, sz)
            XCTAssertEqual(findViews(ofType: UIVisualEffectView.self, in: host.view).count, 0)
        }
    }
}
