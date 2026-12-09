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
import { dirname, join, relative } from 'node:path'

const secretPatterns = [
  /password\s*[:=]\s*\S+/i,
  /access[_ -]?token/i,
  /\bBearer\s+\S+/i,
  /\bBasic\s+[A-Za-z0-9+/=]+/i,
  /device[_ -]?code\s*[:=]\s*\S+/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.heic', '.mp4', '.mov'])

export function validateRequestedTests(resultJson, requestedTests) {
  const root = typeof resultJson === 'string' ? JSON.parse(resultJson) : resultJson
  const matches = new Map(requestedTests.map((test) => [test, []]))
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(visit)
    const identifier = [node.testIdentifier, node.nodeIdentifier, node.name]
      .filter((value) => typeof value === 'string')
      .join(' ')
    for (const test of requestedTests) {
      if (
        new RegExp(
          `(?:^|[/ .])${test.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}(?:\\(\\))?(?:$|[/ .])`,
        ).test(identifier)
      )
        matches.get(test).push(node)
    }
    Object.values(node).forEach(visit)
  }
  visit(root?.testNodes ?? root?.node ?? root)
  return requestedTests.map((test) => {
    const candidates = [...new Set(matches.get(test))]
    assert.equal(candidates.length, 1, `Requested XCTest selector missing or ambiguous: ${test}`)
    assert.equal(candidates[0].result, 'Passed', `Requested XCTest selector did not pass: ${test}`)
    return { test, passed: true }
  })
}

function assertTokenFree(value, path) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.ok(!secretPatterns.some((pattern) => pattern.test(text)), `Secret-like value in ${path}`)
}

export async function publishShellEvidence({ staging, destination, evidence }) {
  const media = []
  const walk = async (directory, privateBundle = false) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      const info = await lstat(path)
      assert.ok(!info.isSymbolicLink(), `Symlink in staged evidence: ${relative(staging, path)}`)
      if (info.isDirectory()) {
        await walk(path, privateBundle || entry.name.endsWith('.xcresult'))
      } else {
        assert.ok(info.isFile(), `Unexpected staged artifact: ${relative(staging, path)}`)
        if (privateBundle) continue
        const extension = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase()
        if (mediaExtensions.has(extension)) media.push(path)
        else if (extension === '.json') assertTokenFree(await readFile(path, 'utf8'), path)
        else assert.fail(`Unexpected staged artifact: ${relative(staging, path)}`)
      }
    }
  }
  await walk(staging)
  assertTokenFree(evidence, 'public evidence')
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const pending = await mkdtemp(join(dirname(destination), '.holi-shell-public-'))
  try {
    await writeFile(join(pending, 'evidence.json'), JSON.stringify(evidence, null, 2), {
      mode: 0o600,
    })
    const captures = join(pending, 'captures')
    if (media.length) await mkdir(captures, { recursive: true, mode: 0o700 })
    for (const [index, source] of media.entries()) {
      const target = join(captures, `${index + 1}-${source.split('/').at(-1)}`)
      await copyFile(source, target)
    }
    await rename(pending, destination)
    return destination
  } catch (error) {
    await rm(pending, { recursive: true, force: true })
    throw error
  }
}
