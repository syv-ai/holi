import { spawn } from 'node:child_process'
import { mkdtemp, opendir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mobileGitPathPolicy } from '@holi/shared/mobile-path-safety'
import { workingCopyFixtureGit } from './working-copy-commit-fixture.mjs'

const policyByteLimit = 4 * 1024 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const processTimeoutMs = 15000

async function inventoryPolicy(root, ancestry, gitRoot = root) {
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
    record(`${prefix}.gitignore`)
    const directory = await opendir(join(root, prefix), { encoding: 'buffer' })
    for await (const entry of directory) {
      const name = utf8.decode(entry.name)
      if (name === '.git') continue
      if (++visited > 10000) throw new Error('Native contract policy inventory exceeds entry limit')
      const path = `${prefix}${name}`
      if (record(path) === 1 && entry.isDirectory()) await visit(`${path}/`, depth + 1)
    }
  }
  if (ancestry !== undefined && !/^[a-f0-9]{40}$/.test(ancestry))
    throw new Error('Invalid immutable fixture ancestry')
  for (const args of [
    ['ls-files', '-z', '--cached'],
    ['ls-tree', '-r', '-t', '--name-only', '-z', ancestry ?? 'HEAD'],
  ]) {
    const paths = utf8.decode(await workingCopyFixtureGit(gitRoot, ...args)).split('\0')
    if (paths.length > 10001) throw new Error('Native contract Git inventory exceeds entry limit')
    for (const path of paths) if (path) record(path)
  }
  await visit('', 0)
  const json = JSON.stringify(Object.fromEntries(decisions))
  if (Buffer.byteLength(json) > policyByteLimit)
    throw new Error('Native contract policy inventory exceeds byte limit')
  return json
}

async function run(binary, args, { timeout = processTimeoutMs, onLine, endpoint } = {}) {
  const child = spawn(binary, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, HOLI_NATIVE_COMMIT_ENDPOINT: endpoint ?? '' },
  })
  let stdout = '',
    stderr = '',
    settled = false,
    timedOut = false,
    outputExceeded = false,
    outputBytes = 0
  const countOutput = (chunk) => {
    outputBytes += Buffer.byteLength(chunk)
    if (outputBytes <= 1024 * 1024) return true
    outputExceeded = true
    child.kill('SIGKILL')
    return false
  }
  const lines = []
  let observer
  let observerFailure
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    if (!countOutput(chunk)) return
    stdout += chunk
    for (;;) {
      const end = stdout.indexOf('\n')
      if (end < 0) break
      const line = stdout.slice(0, end)
      stdout = stdout.slice(end + 1)
      let value
      try {
        value = JSON.parse(line)
      } catch {
        stderr += `Invalid native host output: ${line}\n`
        continue
      }
      lines.push(value)
      if (value.checkpoint && onLine) {
        observer = Promise.resolve()
          .then(() => onLine(value))
          .then(
            () => child.stdin.end('\n'),
            (error) => {
              observerFailure = { error }
              child.kill('SIGKILL')
            },
          )
      }
    }
  })
  child.stderr.on('data', (chunk) => {
    if (countOutput(chunk)) stderr += chunk
  })
  if (!onLine) child.stdin.end()
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeout)
  try {
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve({ code, signal }))
    })
    settled = true
    if (!timedOut && !outputExceeded) await observer
    if (observerFailure) throw observerFailure.error
    if (timedOut) throw new Error(`Native host exceeded ${timeout}ms: ${stderr}`)
    if (outputExceeded) throw new Error('Native host exceeded the output limit')
    return { code, signal, stdout: lines, stderr: stderr + stdout }
  } finally {
    clearTimeout(timer)
    if (!settled) child.kill('SIGKILL')
  }
}

export async function runNativeCommit(
  binary,
  { root, remote, branch, base },
  metadata,
  options = {},
) {
  const policy = await inventoryPolicy(root, base)
  const directory = await mkdtemp(join(tmpdir(), 'holi-native-commit-policy-'))
  try {
    const policyFile = join(directory, 'policy.json')
    await writeFile(policyFile, policy, { mode: 0o600 })
    const args = ['commit', root, remote, branch, JSON.stringify(metadata), policyFile]
    if (options.expectedNativeId) args.push('--expected-native-id', options.expectedNativeId)
    if (options.checkpoint) args.push(JSON.stringify(options.checkpoint))
    return await run(binary, args, options)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function runNativeRecovery(binary, { root, base }, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'holi-native-commit-recovery-'))
  try {
    await workingCopyFixtureGit(directory, 'init', '--template=', '-b', 'policy')
    const policy = await inventoryPolicy(root, base, {
      directory,
      index: join(root, '.git/index'),
      objects: join(root, '.git/objects'),
    })
    const policyFile = join(directory, 'policy.json')
    await writeFile(policyFile, policy, { mode: 0o600 })
    const args = ['recover', root, policyFile]
    if (options.checkpoint) args.push(JSON.stringify(options.checkpoint))
    return await run(binary, args, options)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function probeNativeCommitRecovery(binary, root, options = {}) {
  return run(binary, ['pending', root], options)
}
