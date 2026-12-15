import { defineConfig } from 'vitest/config'
import path from 'path'

// 精度ベンチマーク（ttsAccuracy.test.ts）専用。
// 通常の vitest.config.ts では ttsAccuracy を exclude しているため、
// 同じ設定から exclude 無しで定義する。
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    exclude: ['**/e2e/**', '**/node_modules/**']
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
    global: 'globalThis'
  }
})
