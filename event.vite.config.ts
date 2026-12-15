import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  envDir: '3',
  build: { outDir: '3/frontend/dist' },
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000', '/round2/socket.io': 'http://127.0.0.1:8000' },
  },
});
