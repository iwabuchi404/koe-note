import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    // ttsAccuracy は実 ASR サーバー依存のため通常実行から除外（test:accuracy で実行）
    exclude: ['**/e2e/**', '**/node_modules/**', '**/tests/integration/ttsAccuracy.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@main': path.resolve(__dirname, 'src/main'),
      '@preload': path.resolve(__dirname, 'src/preload'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
      '@shared': path.resolve(__dirname, 'src/shared')
    }
  },
  define: {
    global: 'globalThis',
  }
})