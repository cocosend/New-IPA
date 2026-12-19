import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> MainViewController {
        MainViewController()
    }

    public func updateUIViewController(_ vc: MainViewController, context: Context) {}
}
