# Vercel PWA Release Channel (`releases/vercel/`)

Isolated production PWA release folder for Vercel.

- **Build command:** `npm run release:vercel`
- **Root Vercel config:** [`vercel.json`](../../vercel.json) (`outputDirectory: "dist"`)
- **Contains:** production `dist/` (strictly <= 5 MB, including all 26 optimized jog skins), `vercel.json`, and `RELEASE_INFO.json`.
- **Isolation:** Does not touch `ios/`, `release/ios/`, or `releases/aistudio/`.
