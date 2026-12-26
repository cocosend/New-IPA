import UIKit
import Capacitor

/// UIWindowSceneDelegate for iOS 16–26 UIScene lifecycle.
/// Enforces permanent Light Mode, opaque `#FFFFFF` window surface, and mounts
/// the Pure White Studio SwiftUI shell root controller.
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        AppShellAppearance.applyOpaquePureWhiteChrome()

        let win = UIWindow(windowScene: windowScene)
        win.overrideUserInterfaceStyle = .light
        win.backgroundColor = .white
        win.isOpaque = true
        AppShellAppearance.enforcePureWhiteWindow(win)
        win.rootViewController = PureWhiteShellHostingController()
        self.window = win
        win.makeKeyAndVisible()

        // Forward initial launch URLs and user activities through SceneDelegateProxy.shared
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
