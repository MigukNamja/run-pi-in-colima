import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const appDir = dirname(fileURLToPath(import.meta.url))
const depTree = dirname(dirname(createRequire(resolve(appDir, 'package.json')).resolve('vite/package.json')))
const API_TARGET = `http://127.0.0.1:${process.env.VITO_STEWARD_PORT ?? 4400}`

export const reactRuntimeChunk = {
  name: 'react-runtime',
  test: /node_modules\/(?:react(?:-dom)?|scheduler)\//,
}

export default defineConfig({
  root: appDir,
  base: '/',
  cacheDir: resolve(depTree, '.vite'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': resolve(appDir, 'src'),
      '@open-mercato/cezar-api-client': resolve(appDir, 'src/api-client/index.ts'),
      '@open-mercato/cezar-contract': resolve(appDir, 'src/contract/index.ts'),
    },
  },
  build: {
    outDir: resolve(appDir, 'dist'),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [reactRuntimeChunk],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true, ws: true },
    },
  },
  preview: {
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true, ws: true },
    },
  },
})
