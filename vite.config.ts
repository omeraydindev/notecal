import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // `@/` = src/, used by the shadcn/ui components in src/components/ui (see components.json).
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    // Cloud sync relay from `sync/` (run `npm run dev` there). Same-origin in dev,
    // so the client needs no URL config; production sets VITE_SYNC_URL.
    proxy: {
      '/sync': { target: 'http://localhost:8787', ws: true },
    },
  },
})
