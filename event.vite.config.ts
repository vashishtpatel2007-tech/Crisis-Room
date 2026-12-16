import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  envDir: '3',
  build: { outDir: '3/frontend/dist' },
  server: {
    host: true,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**',
      '**/private-round1/**', '**/1/operation-blackout/**', '**/2/supabase/**', '**/3/tests/**', '**/3/round3/**'] },
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000', '/clues': 'http://127.0.0.1:8000',
      '/round2/socket.io': { target: 'http://127.0.0.1:8000', ws: true } },
  },
});
