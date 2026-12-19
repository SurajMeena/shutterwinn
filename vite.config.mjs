import { defineConfig } from 'vite';
import { readdirSync } from 'node:fs';

// Vite copies public verbatim. Fail closed if a local bundle or credential
// appears there, including leftovers from older releases.
const assets = new Set(['shutterwinn-extension.zip', 'favicon.ico', 'favicon.svg',
  'logo192.png', 'logo512.png', 'manifest.json', 'robots.txt']);
for (const entry of readdirSync('public', { withFileTypes: true })) {
  if (!entry.isFile() || !assets.has(entry.name)) {
    throw new Error(`Unexpected public asset: ${entry.name}. Move it outside public before building.`);
  }
}

export default defineConfig({
  base: '/review/',
  build: { outDir: 'build-culling' },
  server: { host: '127.0.0.1', fs: {
    deny: ['**/.env*', '**/.git/**', '**/*.{pem,key,p12}', '**/{code,culling,work}/**'],
  } },
  test: {
    include: ['src/**/*.test.jsx'],
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/setupTests.js'],
  },
});
