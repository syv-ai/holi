import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'

import { finalizeScreencast } from './native-smoke-recording.mjs'

const [desktop, root, mode, evidence] = process.argv.slice(2)
assert(desktop && root)
if (mode === '--record') {
  const frames = JSON.parse(await readFile(join(root, 'recording.json'), 'utf8')).map((frame) => ({
    ...frame,
    image: Buffer.from(frame.image.data),
  }))
  await finalizeScreencast(frames, { root, evidence, filename: 'interaction.webm' })
} else {
  const rendererBuild = await build({
    configFile: false,
    root: desktop,
    base: './',
    resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      target: 'chrome140',
      outDir: join(root, 'renderer'),
      rollupOptions: { input: join(desktop, 'scripts/pi-vault-hints-native-smoke.tsx') },
    },
  })
  const output = [rendererBuild].flat().flatMap((result) => result.output)
  const entry = output.find((item) => item.type === 'chunk' && item.isEntry)
  assert(entry)
  const styles = output
    .filter((item) => item.fileName.endsWith('.css'))
    .map((item) => '<link rel="stylesheet" href="./' + item.fileName + '">')
    .join('')
  await writeFile(
    join(root, 'renderer/index.html'),
    "<!doctype html><html><head><meta charset=\"UTF-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'\"><title>Pi vault navigation acceptance</title>" +
      styles +
      '</head><body><div id="root"></div><script type="module" src="./' +
      entry.fileName +
      '"></script></body></html>',
  )
  for (const [input, name] of [
    [join(desktop, 'scripts/pi-vault-hints-native-smoke-main.ts'), 'main.cjs'],
    [join(desktop, 'src/preload/index.ts'), 'preload.cjs'],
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
                ? 'module.paths.unshift(' + JSON.stringify(join(desktop, 'node_modules')) + ');'
                : '',
          },
        },
      },
    })
  }
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-pi-vault-1366', main: 'main.cjs' }),
  )
}
