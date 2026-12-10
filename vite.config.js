import { defineConfig, loadEnv } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { patchTelegram } from './scripts/patch-telegram.mjs';

patchTelegram();

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  // Without the chat title the app would not find the chat and would reset its read marks: stop the production build.
  if (mode === 'production' && !env.VITE_CHAT_TITLE) throw new Error('VITE_CHAT_TITLE is not set in .env: set it to the title of the chat');
  return {
    base: './',
    // GramJS is written for Node and needs Buffer/process shims in the browser (its crypto goes to Web Crypto, see scripts/patch-telegram.mjs).
    plugins: [nodePolyfills({ globals: { Buffer: false, process: true, global: true } })],
    // Two pages: the app, and /admin (admin.html), the owner's page that makes the Statistics data.
    build: { target: 'es2020', chunkSizeWarningLimit: 4000, rollupOptions: { input: { main: 'index.html', admin: 'admin.html' } } },
  };
});
