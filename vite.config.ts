import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// The preview server uses the real server's rules, so tests catch anything the policy would block.
const policy = readFileSync('Caddyfile', 'utf8').match(/Content-Security-Policy "(.+)"/)![1];

export default defineConfig({
  worker: { format: 'es' },
  build: { target: 'esnext', assetsInlineLimit: 0 },
  preview: { headers: { 'Content-Security-Policy': policy } },
  // These load their .wasm with new URL(), which the dev pre-bundler breaks.
  optimizeDeps: { exclude: ['mupdf', '@jsquash/jpeg', '@jsquash/webp', '@jsquash/oxipng', 'libheif-js'] },
  test: { include: ['tests/unit/**/*.test.ts'] },
});
