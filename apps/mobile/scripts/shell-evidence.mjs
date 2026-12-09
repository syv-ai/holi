import assert from 'node:assert/strict'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'

const secretPatterns = [
  /password\s*[:=]\s*\S+/i,
  /access[_ -]?token\s*["']?\s*[:=]/i,
  /\bBearer\s+\S+/i,
  /\bBasic\s+[A-Za-z0-9+/=]+/i,
  /device[_ -]?code\s*["']?\s*[:=]/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]
const statuses = new Set(['confirmed', 'failed', 'unconfirmed', 'pending'])
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.heic', '.mp4', '.mov'])

export function validateRequestedTests(resultJson, requestedTests) {
  const root = typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson
  assert.ok(requestedTests.length > 0)
  assert.equal(new Set(requestedTests).size, requestedTests.length)
  const matches = new Map(requestedTests.map((test) => [test, []]))
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(visit)
    const identifiers = [node.testIdentifier, node.nodeIdentifier, node.name]
      .filter((value) => typeof value === 'string')
      .map((value) => value.split('/').at(-1).replace(/\(\)$/, ''))
    for (const test of requestedTests) if (identifiers.includes(test)) matches.get(test).push(node)
    Object.values(node).forEach(visit)
  }
  visit(root?.testNodes ?? root?.node ?? root)
  return requestedTests.map((test) => {
    const candidates = matches.get(test)
    assert.equal(candidates.length, 1, `Requested XCTest selector missing or ambiguous: ${test}`)
    assert.equal(candidates[0].result, 'Passed', `Requested XCTest selector did not pass: ${test}`)
    return { test, passed: true }
  })
}

export async function publishShellEvidence({
  staging,
  destination,
  evidence,
  secrets = [],
  expectedTests = [],
}) {
  const assertTokenFree = (bytes) => {
    const text = bytes.toString()
    assert.ok(
      !secretPatterns.some((pattern) => pattern.test(text)),
      'Secret-like staged evidence withheld',
    )
    assert.ok(
      !secrets.filter(Boolean).some((secret) => bytes.includes(Buffer.from(secret))),
      'Fixture credential in evidence withheld',
    )
  }
  assert.ok((await lstat(staging)).isDirectory() && !(await lstat(staging)).isSymbolicLink())
  const records = new Map()
  const media = []
  const walk = async (directory, captures = false) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const info = await lstat(path)
      assert.ok(!info.isSymbolicLink(), 'Symlink in staged evidence')
      if (info.isDirectory()) {
        if (directory === staging && entry.name.endsWith('.xcresult')) continue
        assert.ok(
          captures || /^phase-[a-z0-9-]+-captures$/.test(entry.name),
          'Unexpected staged directory',
        )
        await walk(path, true)
        continue
      }
      assert.ok(
        info.isFile() && info.nlink === 1 && info.size < 512 * 1024 * 1024,
        'Unexpected staged artifact',
      )
      const extension = extname(entry.name).toLowerCase()
      const bytes = await readFile(path)
      assertTokenFree(bytes)
      if (captures && mediaExtensions.has(extension)) {
        const valid =
          extension === '.png'
            ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
            : ['.jpg', '.jpeg'].includes(extension)
              ? bytes[0] === 255 && bytes[1] === 216
              : bytes.subarray(4, 8).toString() === 'ftyp'
        assert.ok(valid, 'Invalid native capture')
        media.push(path)
      } else {
        assert.ok(
          extension === '.json' || (!captures && extension === '.jsonl'),
          'Unexpected staged artifact',
        )
        if (!captures && extension === '.json')
          records.set(entry.name, JSON.parse(bytes.toString()))
      }
    }
  }
  await walk(staging)
  const terminal = records.get('whole-run-cleanup.json')
  assert.equal(terminal?.runId, evidence.runId, 'Missing matching lifecycle receipt')
  assert.ok(['completed', 'failed', 'interrupted', 'timed-out'].includes(terminal.primaryOutcome))
  assert.ok(['completed', 'incomplete'].includes(terminal.cleanupOutcome))
  const resources = terminal.resources.map(({ resource, status }) => {
    assert.ok(statuses.has(status))
    const name = resource.startsWith('work-command-drain:') ? 'work-command-drain' : resource
    assert.ok(
      [
        'work-command-drain',
        'owned-simulator',
        'managed-git-fixture',
        'owned-build-and-project',
        'finalization',
      ].includes(name),
    )
    return { resource: name, status }
  })
  const phases = [...records.entries()]
    .filter(([name]) => /^phase-[a-z0-9-]+-outcome\.json$/.test(name))
    .map(([, value]) => ({
      phase: value.phase,
      status: value.status,
      tests: value.status === 'passed' ? value.requestedTests : [],
    }))
  if (evidence.status === 'passed') {
    assert.equal(terminal.primaryOutcome, 'completed')
    assert.equal(terminal.cleanupOutcome, 'completed')
    assert.ok(resources.length > 0 && resources.every(({ status }) => status === 'confirmed'))
    assert.ok(expectedTests.length > 0 && media.length > 0)
    assert.ok(phases.every(({ status }) => status === 'passed'))
    const passed = phases.flatMap(({ tests }) =>
      tests.filter(({ passed }) => passed === true).map(({ test }) => test),
    )
    assert.deepEqual(
      [...passed].sort(),
      [...expectedTests].sort(),
      'Native test inventory incomplete',
    )
  } else assert.equal(evidence.status, 'failed')
  const output = {
    ...evidence,
    phases,
    lifecycle: {
      primaryOutcome: terminal.primaryOutcome,
      cleanupOutcome: terminal.cleanupOutcome,
      resources,
    },
    tokenFree: true,
  }
  assertTokenFree(Buffer.from(JSON.stringify(output)))
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const pending = await mkdtemp(join(dirname(destination), '.holi-shell-public-'))
  try {
    await writeFile(join(pending, 'evidence.json'), JSON.stringify(output, null, 2), {
      mode: 0o600,
    })
    if (media.length) await mkdir(join(pending, 'captures'), { mode: 0o700 })
    for (const [index, source] of media.entries())
      await copyFile(source, join(pending, 'captures', `${index + 1}-${source.split('/').at(-1)}`))
    await rename(pending, destination)
    return destination
  } catch (error) {
    await rm(pending, { recursive: true, force: true })
    throw error
  }
}
