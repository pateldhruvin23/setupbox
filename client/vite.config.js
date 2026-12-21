import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Frontend dev server on 5173; /api and sockets proxy to Express on 4000,
// so phones/TVs on your Wi-Fi only need this one address in dev.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/socket.io': { target: 'http://localhost:4000', ws: true },
    },
  },
});
