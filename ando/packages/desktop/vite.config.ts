import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  // One local bundle loaded from disk by the webview: no network cost, so no 500 kB chunk warning.
  build: { outDir: 'dist', target: 'es2022', chunkSizeWarningLimit: 1024 },
});
