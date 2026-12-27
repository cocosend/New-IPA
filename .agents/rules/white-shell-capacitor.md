---
trigger: glob
globs: "*Theme*.swift, *Shell*.swift, *View*.swift, *Bridge*.swift, *Delegate*.swift, Info.plist, capacitor.config.*, src/*"
description: Pure #FFFFFF white shell enforcement (zero gray/Liquid Glass), AppShellTheme vs JogSkin decoupling (4 families), and Capacitor sync guard.
---

# Pure White Shell (`#FFFFFF`), 4 Jog Families & Capacitor Hybrid Guard

1. Clinical Pure-White Shell (`#FFFFFF`):
   - `Info.plist`: MUST set `UIUserInterfaceStyle = Light` and `CADisableMinimumFrameDurationOnPhone = true`.
   - NEVER add `UIDesignRequiresCompatibility` (ignored in iOS 27; causes launch crash on iOS 26.6 when compiled with Xcode 27).
   - Enforce `window.overrideUserInterfaceStyle = .light`, `window.backgroundColor = .white`, SwiftUI `.preferredColorScheme(.light)`, and `.environment(\.backgroundMaterial, nil)`.
   - ZERO materials or translucency in shell chrome: ban `.ultraThinMaterial`, `.thinMaterial`, `UIVisualEffectView`, `UIBlurEffect`. Always use `Color.white.opacity(1.0)`, `.scrollContentBackground(.hidden)`, `.buttonStyle(.plain)`, `configureWithOpaqueBackground()`, and `view.isOpaque = true`.
2. Strict Separation (`AppShellTheme` vs `JogSkin`):
   - `AppShellTheme` controls ONLY outer shell chrome (`#FFFFFF` canvas, `#FAFAFA` elevated capsules, `0.5 pt` `#E5E5EA` hairlines, `#0A0A0C` monospaced typography). Theme preview cards MUST render ONLY outer shell geometry (`A | A•B | B`, thin waveform bars, grid) — ZERO jog wheels inside shell theme cards.
   - `JogSkin` catalog contains STRICTLY 4 families: `SilkFlow`, `AutoCluster`, `MiniDiscNeon` (7 vivid translucent polycarbonate presets + 1600nm diffraction), `MiniDiscObsidian`. No duplicate/legacy themes or extra jogs.
3. Capacitor iOS Integrity:
   - Whenever web assets (`src/`, `capacitor.config.*`) change, rebuild web bundle and run `npx cap sync ios` while preserving all custom native Swift files, `Metal4JogBackend.swift`, `Info.plist` keys, and Xcode `project.pbxproj` target integrity.
