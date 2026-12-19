import SwiftUI
import Capacitor

/// Non-entrypoint SwiftUI wrapper preserved for previews/reference.
/// Application entry point is `@main AppDelegate` + `SceneDelegate` (UIScene lifecycle).
struct CapacitorAppScenePlaceholder: Scene {
    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
        }
    }
}
