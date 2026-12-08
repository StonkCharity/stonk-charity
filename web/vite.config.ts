import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { fileURLToPath } from 'node:url'

/**
 * The site lives in web/, its chain layer in ../lib (shared with the API and the keeper), and the
 * one package.json at the repo root. Run from the root: `npm run dev` / `npm run build`.
 *
 * ⚠ Node polyfills are NOT optional: @solana/web3.js, spl-token and the Raydium SDK reach for
 * `Buffer` and `process` at import time, and without them the page renders blank with no error.
 *
 * ⚠ /api and /logos go to the local API (api/server.mjs, 127.0.0.1:8830) in dev. Sign-in only works
 * against a local API: OAuth returns to the origin that started it.
 */
const root = fileURLToPath(new URL('.', import.meta.url))
const API = process.env.API_ORIGIN ?? 'http://127.0.0.1:8830'
const proxy = {
  '/api': { target: API, changeOrigin: false },
  '/logos': { target: API, changeOrigin: false },
}

export default defineConfig({
  root,
  plugins: [react(), nodePolyfills({ include: ['buffer', 'process', 'stream', 'util', 'events'], globals: { Buffer: true, process: true, global: true } })],
  server: {
    port: 5650,
    strictPort: true,
    // ../lib is outside the Vite root
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
    proxy,
  },
  preview: { port: 5651, strictPort: true, proxy },
  build: {
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
  },
})
