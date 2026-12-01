import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

const sourceDirectory = dirname(fileURLToPath(import.meta.url))
const sourceScript = resolve(sourceDirectory, '../scripts/build-libgit2-ios.mjs')
const preload = resolve(sourceDirectory, 'libgit2-cache-preload.mjs')
const digest = (value) => createHash('sha256').update(value).digest('hex')
const contents = new Map([
  ['lib/libgit2.a', 'simulator library'],
  ['include/git2.h', 'public header'],
  ['COPYING', 'libgit2 license'],
  ['SOURCE.txt', 'pinned source provenance'],
])

function runBuilder(script, args, environment) {
  return spawnSync(process.execPath, ['--import', preload, script, ...args], {
    encoding: 'utf8',
    env: environment,
    timeout: 10_000,
  })
}

function expectSucceeded(result) {
  expect(result.error?.message ?? result.stderr).toBe('')
  expect(result.status, result.stderr).toBe(0)
}

function expectOfflineFailure(result) {
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('offline test: network disabled')
}

async function setup(t) {
  const temporary = await mkdtemp(join(tmpdir(), 'holi-libgit2-cache-'))
  t.onTestFinished(() => rm(temporary, { recursive: true, force: true }))
  const mobile = join(temporary, 'mobile')
  const script = join(mobile, 'scripts/build-libgit2-ios.mjs')
  const install = join(mobile, '.native-deps/libgit2-1.9.7-iphonesimulator/install')
  await mkdir(dirname(script), { recursive: true })
  await writeFile(script, await readFile(sourceScript))
  const env = {
    ...process.env,
    HOLI_IOS_SDK: 'iphonesimulator',
    TEST_SDK_PATH: '/fake/iphonesimulator',
    TEST_COMPILER_PATH: '/fake/toolchain/bin/clang',
  }
  return { mobile, script, install, env }
}

async function seedInstall(script, install, env) {
  const keyResult = runBuilder(script, ['--cache-key'], env)
  expectSucceeded(keyResult)
  const identityHash = keyResult.stdout.trim().split('-').at(-1)
  const files = []
  for (const [path, content] of contents) {
    const target = join(install, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
    files.push({ path, sha256: digest(content) })
  }
  files.sort((left, right) => left.path.localeCompare(right.path))
  const receiptPath = join(install, '.holi-cache-receipt.json')
  await writeFile(receiptPath, JSON.stringify({ identityHash, files }))
  return { identityHash, receiptPath }
}

test('the CLI keys the cache by builder, toolchain, SDK and host inputs', async (t) => {
  const { script, env } = await setup(t)
  const getKey = (overrides = {}, source = script) => {
    const result = runBuilder(source, ['--cache-key'], { ...env, ...overrides })
    expectSucceeded(result)
    return result.stdout.trim()
  }
  const baseline = getKey()
  expect(getKey()).toBe(baseline)
  for (const change of [
    { TEST_CMAKE_VERSION: 'cmake version 4.1.0' },
    { TEST_COMPILER_PATH: '/another/toolchain/bin/clang' },
    { TEST_COMPILER_VERSION: 'Apple clang version 18.0.0' },
    { TEST_SDK_PATH: '/another/sdk' },
    { TEST_SDK_VERSION: '27.0' },
    { TEST_XCODE_VERSION: 'Xcode 27.0' },
    { CFLAGS: '-O0' },
  ])
    expect(getKey(change)).not.toBe(baseline)
  const changedBuilder = join(dirname(script), 'changed-builder.mjs')
  await writeFile(changedBuilder, `${await readFile(script, 'utf8')}\n// builder revision\n`)
  expect(getKey({}, changedBuilder)).not.toBe(baseline)
})

test('the CLI reuses only a validated install and rematerializes app resources', async (t) => {
  const { mobile, script, install, env } = await setup(t)
  await seedInstall(script, install, env)

  const reused = runBuilder(script, [], env)
  expectSucceeded(reused)
  expect(reused.stdout).toContain('Reused validated libgit2 simulator install')
  for (const [source, destination] of [
    ['lib/libgit2.a', 'libgit2.a'],
    ['include/git2.h', 'include/git2.h'],
    ['COPYING', 'COPYING.txt'],
    ['SOURCE.txt', 'SOURCE.txt'],
  ])
    expect(await readFile(join(mobile, 'App_Resources/iOS/libgit2', destination), 'utf8')).toBe(
      contents.get(source),
    )

  await rm(join(mobile, 'App_Resources/iOS/libgit2'), { recursive: true })
  expectSucceeded(runBuilder(script, [], env))
  expect(await readFile(join(mobile, 'App_Resources/iOS/libgit2/libgit2.a'), 'utf8')).toBe(
    contents.get('lib/libgit2.a'),
  )
})

test('the CLI invalidates missing, damaged, corrupt or mismatched cache data', async (t) => {
  const { script, install, env } = await setup(t)
  const { receiptPath } = await seedInstall(script, install, env)
  const failures = [
    async () => rm(join(install, 'lib/libgit2.a')),
    async () => writeFile(join(install, 'lib/libgit2.a'), 'damaged library'),
    async () => writeFile(receiptPath, '{invalid json'),
    async () => rm(receiptPath),
    async () => writeFile(receiptPath, JSON.stringify({ identityHash: 'wrong', files: [] })),
    async () => {
      await mkdir(join(install, 'nested'))
      await writeFile(join(install, 'nested/.holi-cache-receipt.json'), 'unexpected')
    },
    async () => {
      await rm(receiptPath)
      await mkdir(receiptPath)
    },
  ]
  for (const damage of failures) {
    await rm(install, { recursive: true, force: true })
    await seedInstall(script, install, env)
    await damage()
    const result = runBuilder(script, [], env)
    expectOfflineFailure(result)
    expect(await readFile(receiptPath, 'utf8').catch(() => null)).toBe(null)
  }
})

test('the CLI invalidates the previous install before a forced rebuild that fails', async (t) => {
  const { script, install, env } = await setup(t)
  const { receiptPath } = await seedInstall(script, install, env)
  expectOfflineFailure(runBuilder(script, ['--rebuild'], env))
  expect(await readFile(receiptPath, 'utf8').catch(() => null)).toBe(null)
  expectOfflineFailure(runBuilder(script, [], env))
})
