---
trigger: glob
globs: "*.metal, *Metal*.swift, *Renderer*.swift, *Shader*.swift, *Texture*.swift, *Baker*.swift"
description: Metal 4/3 TBDR rendering invariants, ARTSS_METAL4_SDK_AVAILABLE gate, Display P3/EDR, and 60/120 FPS budgets.
---

# Metal 4 / Metal 3 Rendering Invariants (`cocosend/New-IPA`)

1. Strict SDK Gate Invariant (`Metal4JogBackend.swift`):
   - File MUST start on line 1 with `#if ARTSS_METAL4_SDK_AVAILABLE` and end with `}\n#endif`.
   - File MUST contain strictly 1 `#if` and strictly 1 `#endif` directive (verified by `tests/step16.invariants.ts`). NEVER add nested `#if DEBUG` or `#if targetEnvironment(...)` inside `Metal4JogBackend.swift`.
2. Dual Backend Selection:
   - Primary (`@available(iOS 26.0, *)` + `device.supportsFamily(.apple7)` — covers iPhone 12 Pro A14, 16 Pro, 17 Pro): `Metal4JogBackend` using `MTL4CommandQueue`, reusable `MTL4CommandBuffer`, ring of 3 `MTL4CommandAllocator` (`allocator.reset()` per slot), `MTL4ArgumentTable` (`setArgumentTable(_:stages:)`), explicit `MTLResidencySet` (`addResidencySets(_:)`), explicit pass barriers, `MTL4RenderPassDescriptor`, and strict sequence: `waitForDrawable(drawable)` -> `commit([commandBuffer])` -> `signalDrawable(drawable)` -> `drawable.present()`.
   - Fallback (iOS 17–18 or SDK without MTL4): `Metal3JogBackend` with `MTLCommandQueue`, 3-slot shared uniform ring, `DispatchSemaphore(value: 3)`, and exact `commandBuffer.present(drawable, atTime: targetPresentationTimestamp)` (or `present(drawable)` when no valid timestamp is available).
3. Frame Budgets & Display Link:
   - iPhone 12 Pro (60 Hz, 16.67 ms): CPU encode <= 4.17 ms, GPU <= 7.50 ms.
   - iPhone 16/17 Pro (120 Hz, 8.33 ms): CPU encode <= 2.08 ms, GPU <= 3.75 ms.
   - Use `CAMetalDisplayLink` (`preferredFrameLatency = 2`, evaluate platter angle at `update.targetPresentationTimestamp`, `maximumDrawableCount = 3`). Adaptive `preferredFrameRateRange`: `(60, 120, 120)` active, `(20, 30, 30)` idle > 1.5s, instant wake on `touchesBegan`.
   - NEVER reference `CAMetalLayer.displaySyncEnabled` on iOS and NEVER use deprecated `MTLStorageMode.managed`.
4. TBDR, Memoryless MSAA & Swift 6 Concurrency:
   - 4x MSAA render target MUST use `MTLStorageMode.memoryless`, `loadAction = .clear` to `(1,1,1,1)`, `storeAction = .multisampleResolve`, `depthAttachment = nil`.
   - Bake static bezels, 2x2 carbon, scales, and MiniDisc frames once into `.private` textures (`StaticSkinBaker`).
   - `DeckCoverTextureStore` and blit helpers MUST respect Swift 6 strict concurrency (`nonisolated let` for thread-safe `MTLDevice`/`MTLCommandQueue` or capture local references on `@MainActor` before detaching).
5. Display P3 / EDR & Shader Math (`JogShaders.metal`):
   - `CAMetalLayer`: `isOpaque = true`, `pixelFormat = .rgba16Float` (thermal fallback `.bgr10_xr`), `colorspace = extendedLinearDisplayP3`, `wantsExtendedDynamicRangeContent = true`. Calibrate peak Display P3 saturation inside `[0, 1]`; scale only emissive needles/diffraction peaks by `min(currentEDRHeadroom, 2.2)` with Filmic/ACES shoulder rolloff.
   - Use `half`/`half3`/`half4` for color & BRDF; use `float` strictly for UV, angles, phase, and `if` branch predicates. Use `fwidth()` analytical AA.
   - Brushed metal: anisotropic GGX NDF (`alphaT = 0.08`, `alphaB = 0.42`) + Smith masking + deterministic radial scratch map.
   - MiniDisc diffraction: physical track pitch `d = 1600.0` nm, orders `n = 1...8`, `wavelength = abs(dot(L, T) - dot(V, T)) * d / n`, `spectral_zucconi6(wavelength)`.
