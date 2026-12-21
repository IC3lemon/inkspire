import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // works from any folder: GitHub Pages, itch.io, a USB stick with a server
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': { target: 'http://localhost:3000', ws: true } } },
});
