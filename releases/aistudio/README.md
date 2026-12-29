# Google AI Studio Gemini Release Channel (`releases/aistudio/`)

Isolated, conflict-free web-only package ready for direct upload / import into Google AI Studio Build.

- **Build command:** `npm run release:aistudio`
- **Why this avoids AI Studio conflicts:**
  1. Excludes `ios/` (Xcode/Swift) and `public/assets/aistudio/` (85 MB legacy assets).
  2. Excludes `bun.lock`, Capacitor plugins, and PWA service worker overrides.
  3. Emits a standard `package.json` (`vite@^6.3.5`, `typescript@^5.8.3`) and clean `vite.config.ts` (`base: '/'`).
  4. Includes all 26 optimized jog skins (`public/skins/gallery/skin-01.jpg` .. `skin-26.jpg`) and full `src/`.
