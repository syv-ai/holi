import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const [root, evidence] = process.argv.slice(2)
assert(root && evidence, 'runtime and evidence directories required')
const fixture = join(desktop, 'scripts/browser-display-fixture')
const appHintsOnly = process.env.HOLI_509_APP_HINTS_ONLY === '1'
const childHintsAcceptance = process.env.HOLI_758_CHILD_HINTS === '1'
const hintsAcceptance = process.env.HOLI_524_HINTS === '1' || childHintsAcceptance
const toolbarAcceptance = !appHintsOnly && (process.env.HOLI_553_UI === '1' || hintsAcceptance)
const fixtureRoot = join(root, 'app-frame-renderer')
await mkdir(fixtureRoot, { recursive: true })
const reactPlugin = react()
await build({
  configFile: false,
  root: desktop,
  base: './',
  resolve: {
    alias: [
      {
        find: '@/plugin-api',
        replacement: join(desktop, 'scripts/app-frame-renderer-fixture-api.ts'),
      },
      { find: '@', replacement: join(desktop, 'src/renderer/src') },
      { find: 'react-dom', replacement: join(desktop, 'node_modules/react-dom') },
      { find: 'react', replacement: join(desktop, 'node_modules/react') },
    ],
    dedupe: ['react', 'react-dom', 'jotai'],
  },
  plugins: [reactPlugin, tailwindcss()],
  define: { process: JSON.stringify({ env: { NODE_ENV: 'development' } }) },
  build: {
    outDir: join(fixtureRoot, 'dist'),
    emptyOutDir: true,
    lib: {
      entry: join(desktop, 'scripts/app-frame-renderer-fixture.tsx'),
      name: 'HoliAppFrameFixture',
      formats: ['iife'],
      fileName: () => 'fixture.js',
      cssFileName: 'fixture',
    },
  },
})
await writeFile(
  join(fixtureRoot, 'index.html'),
  '<!doctype html><html><head><meta charset="UTF-8"><link rel="stylesheet" href="dist/fixture.css"></head><body><div id="root"></div><script src="dist/fixture.js"></script></body></html>',
)
await build({
  configFile: false,
  root: desktop,
  build: {
    ssr: true,
    target: 'node24',
    outDir: root,
    emptyOutDir: false,
    rollupOptions: {
      input: join(desktop, 'src/preload/index.ts'),
      external: ['electron'],
      output: { format: 'cjs', entryFileNames: 'production-preload.cjs' },
    },
  },
})
await rm(join(evidence, 'frames'), { recursive: true, force: true })
await rm(join(evidence, 'hints-frames'), { recursive: true, force: true })
for (const name of [
  'result.json',
  'electron-smoke.log',
  'browser-before.png',
  'shell-before.png',
  'browser-after.png',
  'vault-app-a.png',
  'vault-app-b.png',
  'app-frame-read-a.png',
  'app-frame-read-b.png',
  'app-hints-light.png',
  'app-hints-dark.png',
  'browser-dark.png',
  'recording.json',
  'rich-affinity.json',
  'multiline-native-interactions.json',
  'multiline-light.png',
  'multiline-dark.png',
  'ui-light.png',
  'ui-dark.png',
  'interaction.mp4',
  'app-hints-interaction.mp4',
  'app-hints-recording.json',
  'hints-result.json',
  'hints-page-light.png',
  'hints-page-dark.png',
  'child-hints-light.png',
  'child-hints-dark.png',
  'child-hints.json',
  'hints-shell-light.png',
  'hints-shell-dark.png',
  'hints-interaction.mp4',
])
  await rm(join(evidence, name), { force: true })
await build({
  configFile: false,
  base: './',
  root: fixture,
  resolve: {
    alias: { '@': join(desktop, 'src/renderer/src') },
    dedupe: ['react', 'react-dom', 'jotai'],
  },
  esbuild: { jsx: 'automatic' },
  plugins: [
    (
      await import(
        pathToFileURL(createRequire(join(desktop, 'package.json')).resolve('@tailwindcss/vite'))
      )
    ).default(),
  ],
  build: { outDir: join(root, 'renderer'), emptyOutDir: true, minify: false },
})
const source = join(desktop, 'scripts/browser-display-smoke.ts')
const toolbarSequence = readFileSync(join(fixture, 'toolbar-sequence.ts'), 'utf8')
const hintsSequence = readFileSync(join(fixture, 'hints-sequence.ts'), 'utf8')
const sequence = hintsAcceptance
  ? toolbarSequence.replace(
      "  await pref(true)\n  await badge('insert')\n",
      `  await pref(true)\n  await badge('insert')\n${hintsSequence}\n`,
    )
  : toolbarSequence
if (hintsAcceptance)
  assert.notEqual(sequence, toolbarSequence, 'hints must run before toolbar actions')
await build({
  configFile: false,
  root: desktop,
  plugins: [
    externalizeDepsPlugin({ exclude: ['@holi/shared', '@duckduckgo/autoconsent'] }),
    {
      name: 'browser-display-toolbar-acceptance',
      enforce: 'pre',
      transform(code, id) {
        if (id !== source) return null
        const imports = code.replace(
          "import { app, BrowserWindow, session, type WebContentsView } from 'electron'",
          "import { app, BrowserWindow, session, ipcMain, nativeImage, type WebContentsView } from 'electron'",
        )
        const mutableWindow = imports.replace(
          'webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }',
          'webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: process.env.HOLI_553_PRELOAD }',
        )
        const forwarding = mutableWindow.replace(
          'sent.push(event)\n      },',
          "sent.push(event)\n        if (!win.webContents.isDestroyed()) win.webContents.send('qa:event', event)\n      },",
        )
        return forwarding.replace(
          '  assert.equal(listeners.size, 0)',
          () =>
            `${toolbarAcceptance || hintsAcceptance ? sequence : ''}\n  assert.equal(listeners.size, 0)`,
        )
      },
    },
  ],
  build: {
    ssr: true,
    target: 'node24',
    outDir: root,
    emptyOutDir: false,
    rollupOptions: {
      input: source,
      external: ['electron'],
      output: {
        format: 'cjs',
        entryFileNames: 'main.cjs',
        banner: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`,
      },
    },
  },
})
await writeFile(
  join(root, 'package.json'),
  JSON.stringify({ name: 'holi-browser-display-qa-523', main: 'main.cjs' }),
)
