import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      // The flashing helper is its own program, run with administrator rights. It is built beside the main bundle.
      rollupOptions: { input: { index: 'src/main/index.ts', helper: 'src/core/flash/helper.ts' } }
    }
  },
  // Sandboxed preload scripts must be CommonJS.
  preload: { build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { plugins: [react()] }
})
