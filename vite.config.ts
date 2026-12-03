import { defineConfig } from 'vite';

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
  ],
  optimizeDeps: {
    exclude: ['@pmndrs/uikit/webgpu'],
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
  },
});
