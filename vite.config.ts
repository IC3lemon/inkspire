import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // works from any folder: GitHub Pages, itch.io, a USB stick with a server
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  // INKSPIRE_API points the dev server at another room server, e.g. one per test run
  server: { proxy: { '/api': { target: process.env.INKSPIRE_API ?? 'http://localhost:3000', ws: true } } },
});
