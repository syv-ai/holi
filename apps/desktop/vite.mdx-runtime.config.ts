import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  configFile: false,
  build: {
    outDir: resolve(__dirname, 'out/mdx-runtime'),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'src/mdx-runtime/runtime.ts'),
      formats: ['es'],
      fileName: () => 'runtime.js',
    },
    rollupOptions: { external: ['react', 'react-dom/client'] },
  },
})
