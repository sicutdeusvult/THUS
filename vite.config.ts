import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The site is built into dist/, which server.mjs serves. In development the API runs on its own port and Vite forwards /api to it.
export default defineConfig({
  plugins: [react()],
  // Resolve web3.js's browser Buffer dependency to the existing pinned npm package.
  resolve: { alias: [{ find: /^buffer$/, replacement: 'buffer/' }] },
  server: { host: '127.0.0.1', port: 5177, proxy: { '/api': `http://127.0.0.1:${process.env.THUS_API_PORT || 8788}` } },
  build: { outDir: 'dist', sourcemap: false, target: 'es2020', chunkSizeWarningLimit: 700, assetsInlineLimit: 0 /* the server's content policy allows fonts from its own origin only, so none is inlined */ },
})
