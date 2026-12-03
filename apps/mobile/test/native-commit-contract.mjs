import { spawnSync } from 'node:child_process'
import { mkdtemp, opendir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'
import { workingCopyFixtureGit } from './working-copy-commit-fixture.mjs'

const policyByteLimit = 4 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// The C host cannot call JavaScript. Supply production decisions only for known
// paths, using filenames and Git metadata without opening working-tree files.
async function inventoryPolicy(root) {
  const decisions = new Map()
  let visited = 0
  function record(path) {
    if (Buffer.byteLength(path) > 4096 || (!decisions.has(path) && decisions.size >= 30000))
      throw new Error('Native contract policy inventory exceeds path limits')
    const decision = mobileGitPathPolicy(path)
    decisions.set(path, decision)
    return decision
  }
  async function visit(prefix, depth) {
    if (depth > 64) throw new Error('Native contract policy inventory exceeds depth limit')
    record(`${prefix}.gitignore`) // Native preparation probes this even when absent.
    const directory = await opendir(join(root, prefix), { encoding: 'buffer' })
    for await (const entry of directory) {
      const name = utf8.decode(entry.name)
      if (name === '.git') continue
      if (++visited > 10000) throw new Error('Native contract policy inventory exceeds entry limit')
      const path = `${prefix}${name}`
      if (record(path) === 1 && entry.isDirectory()) await visit(`${path}/`, depth + 1)
    }
  }
  for (const args of [
    ['ls-files', '-z', '--cached'],
    ['ls-tree', '-r', '-t', '--name-only', '-z', 'HEAD'],
  ]) {
    const paths = utf8.decode(await workingCopyFixtureGit(root, ...args)).split('\0')
    if (paths.length > 10001) throw new Error('Native contract Git inventory exceeds entry limit')
    for (const path of paths) if (path) record(path)
  }
  await visit('', 0)
  const json = JSON.stringify(Object.fromEntries(decisions))
  if (Buffer.byteLength(json) > policyByteLimit)
    throw new Error('Native contract policy inventory exceeds byte limit')
  return json
}

/** Run the native C driver with production policy input, not a Simulator bridge. */
export async function runNativeCommit(binary, { root, remote, branch }, metadata) {
  const policy = await inventoryPolicy(root)
  const directory = await mkdtemp(join(tmpdir(), 'holi-native-commit-policy-'))
  try {
    const policyFile = join(directory, 'policy.json')
    await writeFile(policyFile, policy, { mode: 0o600 })
    const result = spawnSync(
      binary,
      ['commit-working-copy', root, remote, branch, JSON.stringify(metadata), policyFile],
      { encoding: 'utf8', timeout: 15000 },
    )
    if (result.error) throw result.error
    if (result.status !== 0)
      throw new Error(`Native commit exited ${result.signal ?? result.status}: ${result.stderr}`)
    return JSON.parse(result.stdout)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
