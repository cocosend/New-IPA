import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const VIRTUAL_UIKIT_WEBGPU_ID = '\0virtual:uikit-webgpu-stub';

export default defineConfig({
  plugins: [
    {
      name: 'xrblocks-uikit-webgpu-stub',
      enforce: 'pre',
      resolveId(id) {
        if (id === '@pmndrs/uikit/webgpu') {
          return VIRTUAL_UIKIT_WEBGPU_ID;
        }
        return null;
      },
      load(id) {
        if (id === VIRTUAL_UIKIT_WEBGPU_ID) {
          return 'export {};';
        }
        return null;
      },
    },
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'icon.svg',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
      ],
      manifest: {
        id: '/',
        name: 'ARTSS DJ CREATOR',
        short_name: 'ARTSS DJ',
        description:
          'Touch-first dual-deck DJ console with 120 FPS vinyl jogs, instant loop clamps, stems, live DSP FX, and offline deep file crate.',
        theme_color: '#080b10',
        background_color: '#080b10',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        categories: ['music', 'entertainment', 'utilities'],
        icons: [
          {
            src: '/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        file_handlers: [
          {
            action: '/?open=file',
            accept: {
              'audio/mpeg': ['.mp3'],
              'audio/wav': ['.wav'],
              'audio/flac': ['.flac'],
              'audio/ogg': ['.ogg', '.opus'],
              'audio/mp4': ['.m4a', '.aac'],
              'audio/webm': ['.webm'],
              'audio/aiff': ['.aiff', '.aif'],
              'application/json': ['.artss'],
            },
          },
        ],
        shortcuts: [
          {
            name: 'Dual Deck Console',
            short_name: 'Decks',
            url: '/?view=CONTROL',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'FX & Delay Pad',
            short_name: 'FX Pad',
            url: '/?view=FX',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
          {
            name: 'Deep Files & Crate',
            short_name: 'Files',
            url: '/?view=DRIVE',
            icons: [{ src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' }],
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 16,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /\/samples\/.+\.(wav|mp3|ogg|m4a)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'artss-samples-cache',
              expiration: {
                maxEntries: 120,
                maxAgeSeconds: 60 * 60 * 24 * 90,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  optimizeDeps: {
    exclude: ['@pmndrs/uikit/webgpu'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
            return 'firebase';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
