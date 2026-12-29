import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    // The commit this copy is built from, so "See it on GitHub" opens exactly that code. Empty for a copy built by hand.
    define: { __BUILD_COMMIT__: JSON.stringify(process.env['GITHUB_SHA'] ?? '') },
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          // The card writer's own entry. The app starts it as out/main/helper.js, with administrator rights,
          // so it is built next to index.js as a plain file.
          helper: resolve('src/core/flash/helper.ts')
        }
      }
    }
  },
  // Sandboxed preload scripts must be CommonJS.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { plugins: [react()] }
})
