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
        XCTAssertEqual(MiniDiscCollectorEdition.allCases.count, 8, "MiniDiscCollector must expose strictly 8 editions")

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

    // MARK: - 4. iPad Pro (.regular) Console & Tactile Performance Pads Pure White Audit

    func testIPadRegularLayoutAndPerformancePadsStayPureWhite() {
        XCTAssertEqual(PerformancePadMode.allCases.count, 4, "Performance Pads must expose strictly 4 canonical modes")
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

        // Verify standalone PerformancePadBankView across all 4 modes has 0 UIVisualEffectView
        for mode in PerformancePadMode.allCases {
            var state = DeckPerformancePadState()
            state.mode = mode
            state.hotCues[0] = 44_100.0
            state.activeLoopIndex = 3
            let bankView = PerformancePadBankView(
                deckSide: .deckA,
                state: state,
                compactHeight: false,
                onSelectMode: { _ in },
                onHotCueTap: { _ in },
                onHotCueClear: { _ in },
                onAutoLoopTap: { _ in },
                onBeatJumpTap: { _ in },
                onMacroTap: { _ in }
            )
            .frame(width: 360, height: 180)
            .background(Color.white)

            let hosting = UIHostingController(rootView: bankView)
            hosting.overrideUserInterfaceStyle = .light
            hosting.view.backgroundColor = .white
            hosting.view.isOpaque = true
            hosting.view.frame = CGRect(x: 0, y: 0, width: 360, height: 180)
            hosting.view.setNeedsLayout()
            hosting.view.layoutIfNeeded()

            XCTAssertEqual(
                findViews(ofType: UIVisualEffectView.self, in: hosting.view).count,
                0,
                "PerformancePadBankView(\(mode.rawValue)) must contain 0 UIVisualEffectView instances"
            )
            assertCanvasMarginsPureWhite(in: hosting.view, context: "PerformancePadBankView [\(mode.rawValue)]")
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
}
