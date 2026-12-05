import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeNativeTuiProvenance } from './claude-native-tui-provenance.mjs'

const roots = []
async function installation() {
  const root = await mkdtemp(join(tmpdir(), 'claude-provenance-'))
  roots.push(root)
  const base = join(root, 'node_modules/@anthropic-ai')
  const version = '2.1.319'
  await mkdir(join(base, 'claude-code/bin'), { recursive: true })
  await mkdir(join(base, `claude-code-darwin-${process.arch}`), { recursive: true })
  await writeFile(
    join(base, 'claude-code/package.json'),
    JSON.stringify({
      name: '@anthropic-ai/claude-code',
      version,
      bin: { claude: 'bin/claude.exe' },
    }),
  )
  const nativeName = `@anthropic-ai/claude-code-darwin-${process.arch}`
  await writeFile(
    join(base, `claude-code-darwin-${process.arch}/package.json`),
    JSON.stringify({ name: nativeName, version, os: ['darwin'], cpu: [process.arch] }),
  )
  await writeFile(join(base, `claude-code-darwin-${process.arch}/claude`), 'native-payload')
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Claude native provenance', () => {
  it('fingerprints both exact-version packages and the executable inside the installation', async () => {
    const root = await installation()
    const evidence = await claudeNativeTuiProvenance(root, { os: 'darwin', cpu: process.arch })
    expect(evidence.version).toBe('2.1.319')
    expect(evidence.native.version).toBe(evidence.wrapper.version)
    expect(evidence.executable.path.startsWith(root)).toBe(true)
    expect(evidence.executable.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('refuses another installed version', async () => {
    const root = await installation()
    const manifest = join(root, 'node_modules/@anthropic-ai/claude-code/package.json')
    await writeFile(
      manifest,
      JSON.stringify({
        name: '@anthropic-ai/claude-code',
        version: '2.1.318',
        bin: { claude: 'bin/claude.exe' },
      }),
    )
    await expect(
      claudeNativeTuiProvenance(root, { os: 'darwin', cpu: process.arch }),
    ).rejects.toThrow()
  })
})
