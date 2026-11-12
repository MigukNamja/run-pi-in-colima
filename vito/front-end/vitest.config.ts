import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const appDir = dirname(fileURLToPath(import.meta.url))
const depTree = dirname(dirname(createRequire(resolve(appDir, 'package.json')).resolve('vite/package.json')))

export default defineConfig({
  cacheDir: resolve(depTree, '.vite'),
  resolve: {
    alias: {
      '@': resolve(appDir, 'src'),
      '@open-mercato/cezar-api-client': resolve(appDir, 'src/api-client/index.ts'),
      '@open-mercato/cezar-contract': resolve(appDir, 'src/contract/index.ts'),
    },
  },
  test: {
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    passWithNoTests: true,
  },
})
