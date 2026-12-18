import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const alias = { '@': resolve(__dirname, 'src/renderer/src') }

const electronAssetPath: Plugin = {
  name: 'vitest-electron-asset-path',
  enforce: 'pre',
  transform(_code, id) {
    if (!id.includes('?') || !/[?&]asset(?:&|$)/.test(id.slice(id.indexOf('?')))) return null
    const filePath = id.slice(0, id.indexOf('?'))
    return { code: `export default ${JSON.stringify(filePath)}`, map: null }
  },
}

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        plugins: [electronAssetPath],
        test: {
          name: 'node',
          include: ['test/**/*.test.ts', 'src/plugins/*/test/**/*.test.ts'],
          environment: 'node',
          passWithNoTests: true,
          css: { include: [/\.holi\/settings\/theme\.css/, /tailwindcss\/theme\.css/] },
          fileParallelism: false,
          testTimeout: 20_000,
          server: { deps: { inline: [/codemirror-markdown-tables/, /@mobily[/\\]ts-belt/] } },
        },
      },
      {
        resolve: { alias },
        plugins: [react()],
        test: {
          name: 'dom',
          include: [
            'src/renderer/**/*.test.tsx',
            'src/renderer/**/*.test.ts',
            'src/plugins/**/*.test.tsx',
            'test/**/*.test.tsx',
          ],
          environment: 'jsdom',
          setupFiles: ['test/setup.dom.ts'],
          testTimeout: 20_000,
          server: { deps: { inline: [/codemirror-markdown-tables/, /@mobily[/\\]ts-belt/] } },
        },
      },
    ],
  },
})
