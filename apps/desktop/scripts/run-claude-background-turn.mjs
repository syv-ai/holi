import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { claudeNativeTuiProvenance } from '../../../scripts/claude-native-tui-provenance.mjs'

const [installation, output, flag, consent] = process.argv.slice(2)
assert(
  process.platform === 'darwin' &&
    installation &&
    output &&
    flag === '--setup-consent' &&
    consent === 'workspace-and-synthetic-api-key',
  'Expected macOS, installation, new evidence directory and --setup-consent workspace-and-synthetic-api-key',
)
const provenance = await claudeNativeTuiProvenance(installation, { requireRegistryLock: true })
const bin = provenance.executable.path
assert(!bin.startsWith('/Users/'), 'Stage the pinned installation outside /Users for Seatbelt')
const evidence = resolve(output)
await mkdir(evidence, { mode: 0o700 })
const desktop = resolve(import.meta.dirname, '..')
const helpers = resolve(desktop, '../../scripts')
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => abort.abort())
const root = await realpath(await mkdtemp('/tmp/holi-bg-'))
const report = { provenance, root, owners: [], turns: [] }
try {
  process.env.HOLI_928_NATIVE_HELPER = join(helpers, 'pi-native-tui-process.mjs')
  process.env.HOLI_INBOX_CLAUDE_MODEL = join(helpers, 'claude-native-model.mjs')
  await import('./build-posix-lease.mjs')
  const outDir = await mkdtemp(join(desktop, 'build/turn-'))
  try {
    await build({
      configFile: false,
      root: desktop,
      build: {
        ssr: true,
        target: 'node24',
        outDir,
        rollupOptions: {
          input: join(desktop, 'scripts/claude-background-turn.mjs'),
          external: ['electron'],
          output: { format: 'cjs', entryFileNames: 'turn.cjs' },
        },
      },
    })
    const { run } = createRequire(import.meta.url)(join(outDir, 'turn.cjs'))
    await run({ root, bin, setupConsent: consent, signal: abort.signal, report })
    report.ok = true
  } finally {
    await rm(outDir, { recursive: true })
  }
} finally {
  if (report.owners.every((o) => o.nativeDrained && o.removed)) await rm(root, { recursive: true })
  await writeFile(join(evidence, 'turn.json'), JSON.stringify(report, null, 2), {
    flag: 'wx',
    mode: 0o600,
  })
}
