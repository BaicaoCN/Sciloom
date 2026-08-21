import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@sciloom/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@sciloom/protocol': resolve(__dirname, 'packages/protocol/src/index.ts'),
      '@sciloom/schemas': resolve(__dirname, 'packages/schemas/src/index.ts'),
      '@sciloom/ui/editor': resolve(__dirname, 'packages/ui/src/editor.ts'),
      '@sciloom/ui/reader': resolve(__dirname, 'packages/ui/src/reader.ts'),
      '@sciloom/ui/table': resolve(__dirname, 'packages/ui/src/table.ts'),
      '@sciloom/ui': resolve(__dirname, 'packages/ui/src/index.ts')
    }
  },
  test: { environment: 'node', include: ['packages/testing/src/**/*.test.ts', 'packages/testing/src/**/*.test.tsx', 'apps/desktop/src/renderer/src/**/*.test.tsx'] }
})
