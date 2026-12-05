import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeNativeTuiProvenance } from './claude-native-tui-provenance.mjs'

const roots = []
const version = '2.1.319'
const options = { os: 'darwin', cpu: process.arch }
async function installation() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-provenance-')))
  roots.push(root)
  const base = join(root, 'node_modules/@anthropic-ai')
  await mkdir(join(base, 'claude-code/bin'), { recursive: true })
  await mkdir(join(base, 'claude-code-darwin-' + process.arch), { recursive: true })
  await writeFile(
    join(base, 'claude-code/package.json'),
    JSON.stringify({
      name: '@anthropic-ai/claude-code',
      version,
      bin: { claude: 'bin/claude.exe' },
    }),
  )
  const name = '@anthropic-ai/claude-code-darwin-' + process.arch
  await writeFile(
    join(base, 'claude-code-darwin-' + process.arch, 'package.json'),
    JSON.stringify({ name, version, os: ['darwin'], cpu: [process.arch] }),
  )
  await writeFile(join(base, 'claude-code-darwin-' + process.arch, 'claude'), 'native-payload')
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

test('Claude provenance fingerprints exact packages without claiming native execution', async () => {
  const root = await installation()
  const evidence = await claudeNativeTuiProvenance(root, options)
  assert.equal(evidence.version, version)
  assert.equal(evidence.native.version, evidence.wrapper.version)
  assert(evidence.executable.path.startsWith(root))
  assert.match(evidence.executable.sha256, /^[a-f0-9]{64}$/)
  assert.equal(evidence.origin.verified, false)
})

test('Claude provenance refuses another installed version', async () => {
  const root = await installation()
  await writeFile(
    join(root, 'node_modules/@anthropic-ai/claude-code/package.json'),
    JSON.stringify({
      name: '@anthropic-ai/claude-code',
      version: '2.1.318',
      bin: { claude: 'bin/claude.exe' },
    }),
  )
  await assert.rejects(claudeNativeTuiProvenance(root, options))
})

test('Claude provenance refuses an executable outside the owned installation', async () => {
  const root = await installation()
  const outside = await installation()
  const binary = join(
    root,
    'node_modules/@anthropic-ai/claude-code-darwin-' + process.arch,
    'claude',
  )
  await rm(binary)
  await symlink(
    join(outside, 'node_modules/@anthropic-ai/claude-code-darwin-' + process.arch, 'claude'),
    binary,
  )
  await assert.rejects(claudeNativeTuiProvenance(root, options), /escaped/)
})

test('Claude registry admission requires an exact official HTTPS lock and SRI', async () => {
  const root = await installation()
  const locked = { ...options, requireRegistryLock: true }
  await assert.rejects(claudeNativeTuiProvenance(root, locked))
  const packages = Object.fromEntries(
    ['claude-code', 'claude-code-darwin-' + process.arch].map((name) => [
      'node_modules/@anthropic-ai/' + name,
      {
        version,
        resolved:
          'https://registry.npmjs.org/@anthropic-ai/' +
          name +
          '/-/' +
          name +
          '-' +
          version +
          '.tgz',
        integrity: 'sha512-' + Buffer.alloc(64, 1).toString('base64'),
      },
    ]),
  )
  const publish = () => writeFile(join(root, 'package-lock.json'), JSON.stringify({ packages }))
  await publish()
  const recorded = await claudeNativeTuiProvenance(root, locked)
  assert.equal(recorded.origin.packages.length, 2)
  assert.match(recorded.origin.lockfileSha256, /^[a-f0-9]{64}$/)
  // A constructed lock records origin claims; it is not independent registry attestation.
  assert.equal(recorded.origin.verified, false)
  packages['node_modules/@anthropic-ai/claude-code'].resolved =
    'http://registry.npmjs.org/package.tgz'
  await publish()
  await assert.rejects(claudeNativeTuiProvenance(root, locked), /untrusted/)
})
