/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
const pilot = process.env.VITE_TAURI_PILOT === '1';
const env = pilot ? loadEnv('desktop', process.cwd(), 'VITE_SUPABASE_') : {};
export default defineConfig(({ mode }) => ({
  ...(mode === 'desktop' ? {
    envDir: false,
    define: {
      'import.meta.env.VITE_API_URL': 'undefined',
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(env.VITE_SUPABASE_URL) ?? 'undefined',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(env.VITE_SUPABASE_ANON_KEY) ?? 'undefined',
    },
  } : {}),
  plugins: [react()],
  // Honor PORT (set by preview tooling) so a busy 5173 doesn't collide.
  server: {
    port: Number(process.env.PORT) || 5173,
    // Dev only: same-origin "/api/..." → backend. Production uses VITE_API_URL in src/api/client.ts.
    proxy: {
      '/api': { target: process.env.VITE_API_TARGET || 'http://localhost:3000', changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    css: false,
  },
}))
