import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const DISABLED_WS_CLIENT_STUB = `
const sheetsMap = new Map();
export function updateStyle(id, content) {
  if (typeof document === 'undefined') return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    if (style.parentNode) style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
const BaseEl = typeof HTMLElement !== 'undefined' ? HTMLElement : class {};
export class ErrorOverlay extends BaseEl {}
`;

function safeDisabledWsClientPlugin(): Plugin {
  return {
    name: 'safe-disabled-ws-client',
    apply: 'serve',
    enforce: 'pre',
    transform(_code, id) {
      if (id.includes('/vite/dist/client/client.mjs') || id.endsWith('/@vite/client')) {
        return { code: DISABLED_WS_CLIENT_STUB, map: null };
      }
      return null;
    },
  };
}

function excludePreviewAssetsPlugin(): Plugin {
  let outDir = 'dist';
  return {
    name: 'exclude-preview-aistudio-assets',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = config.build.outDir || 'dist';
    },
    closeBundle() {
      const target = path.resolve(process.cwd(), outDir, 'assets', 'aistudio');
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    },
  };
}

function noopVirtualPwaPlugin(): Plugin {
  const virtualId = 'virtual:pwa-register';
  const resolvedId = '\0virtual:pwa-register';
  return {
    name: 'noop-virtual-pwa-register',
    resolveId(id) {
      if (id === virtualId) return resolvedId;
      return null;
    },
    load(id) {
      if (id === resolvedId) {
        return 'export function registerSW() { return async () => {}; }\n';
      }
      return null;
    },
  };
}

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.length > 0 ? parsed.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function readGitShortSha(): string {
  try {
    const out = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
    return out.length > 0 ? out : 'local';
  } catch {
    return 'local';
  }
}

const isCapacitorIosOrPwaDisabled =
  process.env.CAPACITOR_IOS_BUILD === '1' || process.env.DISABLE_PWA === '1';

const buildMetaPayload = {
  version: readPackageVersion(),
  shortSha: readGitShortSha(),
  builtAt: new Date().toISOString(),
  releaseTag: process.env.RELEASE_TAG || 'dev',
  iosNativeBuild: isCapacitorIosOrPwaDisabled,
};

export default defineConfig({
  base: './',
  define: {
    __BUILD_META__: JSON.stringify(buildMetaPayload),
  },
  plugins: [
    safeDisabledWsClientPlugin(),
    excludePreviewAssetsPlugin(),
    ...(isCapacitorIosOrPwaDisabled
      ? [noopVirtualPwaPlugin()]
      : [
          VitePWA({
            registerType: 'prompt',
            injectRegister: false,
            includeAssets: [
              'favicon.ico',
              'og-preview.png',
              'assets/artss-logo.png',
              'icon.svg',
              'apple-touch-icon.png',
              'pwa-192x192.png',
              'pwa-512x512.png',
              'pwa-maskable-512x512.png',
            ],
            manifest: {
              id: '/',
              name: 'ARTSS DJ',
              short_name: 'iDJARTSS',
              description:
                'Zero-latency touch-first dual-deck DJ workstation with harmonic AutoMix, 3-band EQ isolator, and 16-pad sampler.',
              theme_color: '#0A0A0C',
              background_color: '#0A0A0C',
              display: 'standalone',
              orientation: 'any',
              start_url: '/',
              scope: '/',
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
            },
            workbox: {
              globPatterns: ['**/*.{js,css,html,ico,png,jpg,jpeg,svg,woff,woff2}'],
              globIgnores: ['**/assets/aistudio/**'],
              cleanupOutdatedCaches: true,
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
                      maxEntries: 10,
                      maxAgeSeconds: 60 * 60 * 24 * 365,
                    },
                    cacheableResponse: {
                      statuses: [0, 200],
                    },
                  },
                },
              ],
            },
            devOptions: {
              enabled: false,
            },
          }),
        ]),
  ],
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: false,
    ws: false,
  },
  preview: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
  build: {
    target: 'safari15',
    // Strictly prevent AudioWorklet / Worker scripts from ever being inlined into data: URLs
    // (WebKit / Capacitor WKWebView rejects or flakes on data: URL AudioWorklet modules).
    assetsInlineLimit: 0,
  },
  worker: {
    format: 'es',
  },
});
