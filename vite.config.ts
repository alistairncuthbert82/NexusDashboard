import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// NEXUS Command Centre configuration
export default defineConfig({
  plugins: [react()],

  server: {
    proxy: {
      // Local API backend
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      // GPU monitor service (gpu-monitor/server.mjs on :8765)
      '/gpu': {
        target: 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
    },
  },
})