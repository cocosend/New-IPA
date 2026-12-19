import UIKit
import Capacitor

/// UIWindowSceneDelegate for Capacitor 8.5+ / Xcode 27 UIScene lifecycle.
/// Instantiates exactly ONE `MainViewController` (no `UISceneStoryboardFile`).
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let win = UIWindow(windowScene: windowScene)
        win.backgroundColor = UIColor(red: 11.0 / 255.0, green: 13.0 / 255.0, blue: 16.0 / 255.0, alpha: 1.0)
        win.rootViewController = MainViewController()
        self.window = win
        win.makeKeyAndVisible()

        // Forward initial launch URLs and user activities through SceneDelegateProxy.shared
        for context in connectionOptions.urlContexts {
            SceneDelegateProxy.shared.handle(openURL: context.url)
        }
        for activity in connectionOptions.userActivities {
            SceneDelegateProxy.shared.handle(userActivity: activity)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            SceneDelegateProxy.shared.handle(openURL: context.url)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.handle(userActivity: userActivity)
    }
}
