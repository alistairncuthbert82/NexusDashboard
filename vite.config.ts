import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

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
      // System telemetry (cpu / memory / disk) from the same service
      '/system': {
        target: 'http://127.0.0.1:8765',
        changeOrigin: true,
      },
    },
  },

  // Vitest: component tests run in a DOM environment.
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    css: false,
    // Vitest runs the frontend component tests (DOM/jsdom). The Node-native
    // scripts under server/** (e.g. server/workflows/*.test.mjs) call
    // process.exit and are meant to be run via `node --test`, so keep them out
    // of vitest's default *.test.mjs glob (their checks all pass under node).
    exclude: ['**/node_modules/**', '**/dist/**', 'server/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      // Baseline coverage floor — deliberately low for an early-stage app.
      // Raise these as the suite grows; CI fails if coverage drops below them.
      thresholds: { lines: 2, statements: 2, functions: 1, branches: 1 },
    },
  },
})