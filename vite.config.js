import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  base: './',
  // GramJS is written for Node and needs Buffer/process/crypto shims in the browser.
  plugins: [nodePolyfills({ globals: { Buffer: false, process: true, global: true } })],
  build: { target: 'es2020', chunkSizeWarningLimit: 4000 },
});
