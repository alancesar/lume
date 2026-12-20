/// <reference types="vitest/config" />
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The backend CLI listens on port 8000 by default (`uv run python -m smarthouse --fake`).
const apiTarget = process.env.SMARTHOUSE_API ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    proxy: {
      // SSE goes through the same proxy; http-proxy streams the response as is.
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    // Let src/tokens.test.ts read index.css with ?raw (Vitest blanks CSS by default).
    css: { include: [/index\.css/] },
    restoreMocks: true,
    unstubGlobals: true,
  },
})
