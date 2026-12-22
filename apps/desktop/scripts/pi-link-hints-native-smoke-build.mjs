import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'

const [desktop, root] = process.argv.slice(2)
assert(desktop && root)
const rendererBuild = await build({
  configFile: false,
  root: desktop,
  base: './',
  resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
  plugins: [react(), tailwindcss()],
  build: {
    target: 'chrome140',
    outDir: join(root, 'renderer'),
    rollupOptions: {
      input: fileURLToPath(new URL('./pi-link-hints-native-smoke.tsx', import.meta.url)),
    },
  },
})
const rendererOutput = [rendererBuild].flat().flatMap((result) => result.output)
const entry = rendererOutput.find((item) => item.type === 'chunk' && item.isEntry)
assert(entry, 'native renderer entry missing')
const styles = rendererOutput
  .filter((item) => item.fileName.endsWith('.css'))
  .map((item) => `<link rel="stylesheet" href="./${item.fileName}">`)
  .join('')
await writeFile(
  join(root, 'renderer/index.html'),
  `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"><title>Pi link acceptance</title>${styles}</head><body><div id="root"></div><script type="module" src="./${entry.fileName}"></script></body></html>`,
)
for (const [input, name] of [
  [fileURLToPath(new URL('./pi-link-hints-native-smoke-main.ts', import.meta.url)), 'main.cjs'],
  [fileURLToPath(new URL('../src/preload/index.ts', import.meta.url)), 'preload.cjs'],
]) {
  await build({
    configFile: false,
    root: desktop,
    plugins: [externalizeDepsPlugin({ exclude: ['@holi/shared'] })],
    build: {
      ssr: true,
      target: 'node24',
      outDir: root,
      emptyOutDir: false,
      rollupOptions: {
        input,
        external: ['electron'],
        output: {
          format: 'cjs',
          entryFileNames: name,
          banner:
            name === 'main.cjs'
              ? `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`
              : '',
        },
      },
    },
  })
}
await writeFile(
  join(root, 'package.json'),
  JSON.stringify({ name: 'holi-pi-link-hints-805', main: 'main.cjs' }),
)
