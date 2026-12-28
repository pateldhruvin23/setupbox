import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Frontend dev server on 5173; /api and sockets proxy to Express on 4000,
// so phones/TVs on your Wi-Fi only need this one address in dev.
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('qrcode')) return 'vendor-qr';
            if (id.includes('hls.js')) return undefined; // keep lazy hls chunk separate
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
  preview: {
    proxy: {
      '/api': 'http://localhost:4000',
      '/socket.io': { target: 'http://localhost:4000', ws: true },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/socket.io': { target: 'http://localhost:4000', ws: true },
    },
  },
});
