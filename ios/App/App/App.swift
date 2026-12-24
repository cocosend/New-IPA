import SwiftUI

/// Non-entrypoint SwiftUI scene wrapper preserved for previews/reference.
/// Application entry point is `@main AppDelegate` + `SceneDelegate` (UIScene lifecycle).
struct PureWhiteStudioScenePlaceholder: Scene {
    var body: some Scene {
        WindowGroup {
            StudioShellRootView()
                .pureWhiteShellSurface()
        }
    }
}
