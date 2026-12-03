import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// `@` is declared in tsconfig.json (`paths`, the source of truth) and repeated in
// electron.vite.config.ts; the three have to agree.
const alias = { '@': resolve(__dirname, 'src/renderer/src') }

// In production, Electron Vite turns ?asset imports into unpacked file paths.
// Node tests need that same contract, not execution of the imported browser script.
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
        // Existing main/state/git suite — node environment, serialised.
        resolve: { alias },
        plugins: [electronAssetPath],
        test: {
          name: 'node',
          tags: [{ name: 'macos', skip: process.platform !== 'darwin' }],
          include: ['test/**/*.test.ts', 'src/plugins/*/test/**/*.test.ts'],
          environment: 'node',
          passWithNoTests: true,
          // Vitest swaps every CSS import for an empty string unless it is
          // included here, `?raw` too. Main reads two as text: the vault
          // seed's theme, and Tailwind's palette for vault apps.
          css: { include: [/\.holi\/settings\/theme\.css/, /tailwindcss\/theme\.css/] },
          // One file at a time — do NOT let test files run in parallel.
          //
          // Kept through the server's deletion even though the suites that forced it (the mirror
          // and bridge tests) are gone, because the cause is coming straight back: the vault
          // store is a chokidar watcher, and watcher suites are *event*-bound, not CPU-bound.
          // Parallel forks contend for the fsevents backend and the event loop, so an `add`
          // that normally lands in ~200ms blows past an 8s wait and the suite goes red for
          // reasons with nothing to do with the code under test. Measured then: ~1-in-3
          // failures parallel, 0-in-N serialised. Pure CPU load barely moved the rate.
          //
          // fileParallelism: false is the Vitest 4 lever (it pins maxWorkers to 1). BEWARE:
          // the Vitest 3 form — `poolOptions: { forks: { singleFork: true } }` — is SILENTLY
          // IGNORED by Vitest 4 (deprecation warning, key discarded). This suite carried that
          // dead form for two sessions and ran fully parallel the whole time; that is what
          // made the flake "come back".
          //
          // The matching *production* lesson, for whoever rebuilds the watcher: fsevents can
          // genuinely drop an add/unlink (measured — the raw event never fires), so the store
          // must self-heal on a timer rather than trust event delivery for correctness.
          //
          // Do NOT "fix" a future flake by widening the waits. Measure first: both chokidar
          // theories in this repo that looked obvious were wrong (4b023b4 — a file that lives
          // for milliseconds is delivered as NOTHING AT ALL, and usePolling makes it worse).
          fileParallelism: false,
          // Vitest's 5s default is wrong for this suite, and not by a little. Nothing
          // here mocks git: a single test can build a bare repo, clone it twice,
          // publish, merge and pull — dozens of real process spawns, serialised by
          // `fileParallelism: false` above. Several tests sit around 4-6s, so the
          // default turns ordinary variance into a red suite.
          //
          // This is NOT the "widen the wait" mistake the comment above warns about.
          // A test timeout only bounds a FAILURE; it never slows a passing test, and
          // every assertion that waits for something waits on a condition rather than
          // a duration. Raising it changes what a failure looks like, not whether one
          // is detected.
          testTimeout: 20_000,
          // As in the dom project below: a plugin's pure renderer modules
          // import `@/plugin-api`, which re-exports the editor stack, and
          // `codemirror-markdown-tables` reaches `@mobily/ts-belt`, whose ESM
          // build uses directory imports Node will not resolve.
          server: { deps: { inline: [/codemirror-markdown-tables/, /@mobily[/\\]ts-belt/] } },
        },
      },
      {
        // Renderer component behaviour — jsdom + Testing Library.
        resolve: { alias },
        plugins: [react()],
        test: {
          name: 'dom',
          tags: [{ name: 'macos', skip: process.platform !== 'darwin' }],
          // `.test.ts` too: pure renderer modules (the empty view's arcade)
          // test without a component, and nothing else picks them up.
          include: [
            'src/renderer/**/*.test.tsx',
            'src/renderer/**/*.test.ts',
            'src/plugins/**/*.test.tsx',
            'test/**/*.test.tsx',
          ],
          environment: 'jsdom',
          setupFiles: ['test/setup.dom.ts'],
          // Long interactive flows take over 5s on CI's Intel runner (one measured
          // 2.3s and 5.1s on the same code in two runs) with nothing wrong. As in
          // the node project, this bounds a failure and never slows a pass. It is
          // not for races: a test that assumes something already happened fails
          // here as it would anywhere, and those wait on the condition instead.
          testTimeout: 20_000,
          // `codemirror-markdown-tables` depends on `@mobily/ts-belt`, whose ESM
          // build uses directory imports (`.../Function`) that Node will not
          // resolve. Inlining hands them to Vite, which does. This only surfaced
          // when `editor/extensions.ts` gained its first test — nothing in
          // this suite had ever imported the editor stack before.
          server: { deps: { inline: [/codemirror-markdown-tables/, /@mobily[/\\]ts-belt/] } },
        },
      },
    ],
  },
})
