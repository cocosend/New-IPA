import PhotosUI
import SwiftUI
import UIKit

/// Native `PHPickerViewController` bridge for importing custom square deck covers (`+ ФОТО A / B`)
/// without requiring full photo-library read permissions.
public struct DeckCoverPickerView: UIViewControllerRepresentable {
    public let deckSide: JogDeckSide
    public let onImagePicked: (UIImage) -> Void
    public let onDismiss: () -> Void

    public init(
        deckSide: JogDeckSide,
        onImagePicked: @escaping (UIImage) -> Void,
        onDismiss: @escaping () -> Void
    ) {
        self.deckSide = deckSide
        self.onImagePicked = onImagePicked
        self.onDismiss = onDismiss
    }

    public func makeCoordinator() -> Coordinator {
        Coordinator(onImagePicked: onImagePicked, onDismiss: onDismiss)
    }

    public func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .images
        config.selectionLimit = 1
        config.preferredAssetRepresentationMode = .current

        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        picker.overrideUserInterfaceStyle = .light
        return picker
    }

    public func updateUIViewController(_ uiViewController: PHPickerViewController, context: Context) {
        uiViewController.overrideUserInterfaceStyle = .light
    }

    public final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        private let onImagePicked: (UIImage) -> Void
        private let onDismiss: () -> Void

        public init(
            onImagePicked: @escaping (UIImage) -> Void,
            onDismiss: @escaping () -> Void
        ) {
            self.onImagePicked = onImagePicked
            self.onDismiss = onDismiss
        }

        public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            guard let itemProvider = results.first?.itemProvider,
                  itemProvider.canLoadObject(ofClass: UIImage.self) else {
                Task { @MainActor in
                    onDismiss()
                }
                return
            }

            itemProvider.loadObject(ofClass: UIImage.self) { [weak self] object, _ in
                let loadedImage = object as? UIImage
                Task { @MainActor in
                    if let img = loadedImage {
                        self?.onImagePicked(img)
                    }
                    self?.onDismiss()
                }
            }
        }
    }
}
