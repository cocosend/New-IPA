# Unsigned ARM64 iOS IPA Release Channel (`releases/ipa/` -> CI `release/ios/`)

Hybrid Option A iOS release channel:
- Full PWA console (`dist/`) running in an opaque `WKWebView` inside `MainViewController`.
- Native Metal 4 / Metal 3 `MetalJogHostView` (240 Hz `JogPhysicsEngine` + CoreHaptics + 26 custom disc artwork loader via `DeckCoverTextureStore`) mounted directly over Deck A & Deck B jog slots.
- Built on `macos-26` via `.github/workflows/ci-build-test-ipa.yml` and published via `.github/workflows/release-on-workflow-complete.yml` (`release/ios/*.ipa`, `SHA256SUMS.txt`, `release-manifest.json`, `IPA_PASSPORT.md`).
- Strictly 0 `_CodeSignature`, 0 `embedded.mobileprovision`, pure `arm64`, 6-point audit enforced.
