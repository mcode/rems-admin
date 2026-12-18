import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '',
  plugins: [
    react(),
    {
      name: 'rems-admin-runtime-config',
      transformIndexHtml: {
        order: 'post',
        handler() {
          return [{ tag: 'script', attrs: { src: '/runtime-config.js' }, injectTo: 'head-prepend' }];
        }
      }
    }
  ],
  define: {
    'process.env.RESOURCE_SERVER': 'globalThis.REMS_ADMIN_CONFIG.RESOURCE_SERVER',
    'process.env.VITE_AUTH': 'globalThis.REMS_ADMIN_CONFIG.VITE_AUTH',
    'process.env.VITE_CLIENT': 'globalThis.REMS_ADMIN_CONFIG.VITE_CLIENT',
    'process.env.VITE_REALM': 'globalThis.REMS_ADMIN_CONFIG.VITE_REALM'
  }
});
