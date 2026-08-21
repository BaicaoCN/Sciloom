import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

const root = __dirname
const aliases = {
  '@sciloom/core': resolve(root, 'packages/core/src/index.ts'),
  '@sciloom/protocol': resolve(root, 'packages/protocol/src/index.ts'),
  '@sciloom/schemas': resolve(root, 'packages/schemas/src/index.ts'),
  '@sciloom/ui/editor': resolve(root, 'packages/ui/src/editor.ts'),
  '@sciloom/ui/reader': resolve(root, 'packages/ui/src/reader.ts'),
  '@sciloom/ui/table': resolve(root, 'packages/ui/src/table.ts'),
  '@sciloom/ui': resolve(root, 'packages/ui/src/index.ts')
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: aliases },
    build: { lib: { entry: resolve(root, 'apps/desktop/src/main/index.ts') } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: aliases },
    build: { lib: { entry: resolve(root, 'apps/desktop/src/preload/index.ts') } }
  },
  renderer: {
    root: resolve(root, 'apps/desktop/src/renderer'),
    resolve: { alias: aliases },
    plugins: [react()],
    build: { rollupOptions: { input: resolve(root, 'apps/desktop/src/renderer/index.html') } }
  }
})
