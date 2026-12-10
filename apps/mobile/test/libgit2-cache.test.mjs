import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { buildLibgit2 } from '../scripts/build-libgit2-ios.mjs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from 'vitest'

const sourceDirectory = dirname(fileURLToPath(import.meta.url))
const sourceScript = resolve(sourceDirectory, '../scripts/build-libgit2-ios.mjs')
const cancellationPatch = resolve(sourceDirectory, '../scripts/libgit2-cancellation-patch.mjs')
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
  const helper = join(dirname(script), 'libgit2-cancellation-patch.mjs')
  const install = join(mobile, '.native-deps/libgit2-1.9.7-iphonesimulator/install')
  await mkdir(dirname(script), { recursive: true })
  await writeFile(script, await readFile(sourceScript))
  await writeFile(helper, await readFile(cancellationPatch))
  const env = {
    ...process.env,
    HOLI_IOS_SDK: 'iphonesimulator',
    TEST_SDK_PATH: '/fake/iphonesimulator',
    TEST_COMPILER_PATH: '/fake/toolchain/bin/clang',
  }
  return { mobile, script, helper, install, env }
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
  const { script, helper, env } = await setup(t)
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
    { CMAKE_BUILD_TYPE: 'Debug' },
  ])
    expect(getKey(change)).not.toBe(baseline)
  const changedBuilder = join(dirname(script), 'changed-builder.mjs')
  await writeFile(changedBuilder, `${await readFile(script, 'utf8')}\n// builder revision\n`)
  expect(getKey({}, changedBuilder)).not.toBe(baseline)
  const helperKey = getKey()
  await writeFile(helper, `${await readFile(helper, 'utf8')}\n`)
  expect(getKey()).not.toBe(helperKey)
  const toolchain = join(dirname(script), 'toolchain.cmake')
  await writeFile(toolchain, 'set(CMAKE_SYSTEM_NAME iOS)\n')
  const firstToolchainKey = getKey({ CMAKE_TOOLCHAIN_FILE: toolchain })
  await writeFile(toolchain, 'set(CMAKE_SYSTEM_NAME iOS)\nset(CMAKE_OSX_ARCHITECTURES arm64)\n')
  expect(getKey({ CMAKE_TOOLCHAIN_FILE: toolchain })).not.toBe(firstToolchainKey)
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

test('the CLI does not reuse an install after its cancellation helper changes', async (t) => {
  const { script, helper, install, env } = await setup(t)
  const { receiptPath } = await seedInstall(script, install, env)
  await writeFile(helper, `${await readFile(helper, 'utf8')}\n`)

  const result = runBuilder(script, [], env)
  expectOfflineFailure(result)
  expect(result.stdout).not.toContain('Reused validated libgit2 simulator install')
  expect(await readFile(receiptPath, 'utf8').catch(() => null)).toBe(null)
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

async function createSourceArchive(directory) {
  const source = join(directory, 'libgit2-1.9.7')
  for (const [path, content] of [
    [
      'src/libgit2/repository.c',
      `int git_repository_open_ext(\nrepo) {\nrepo = repository_alloc();\n\tGIT_ERROR_CHECK_ALLOC(repo);\nreturn 0;\n}`,
    ],
    ['include/git2/repository.h', 'GIT_EXTERN(int) git_repository_open_ext('],
    [
      'src/libgit2/merge_driver.c',
      'if ((error = git_attr_get(&value, repo, 0, path, "merge")) < 0)',
    ],
    [
      'src/libgit2/transports/http.c',
      'if (allow_replay && git_http_response_is_redirect(response)) {',
    ],
    [
      'src/libgit2/streams/socket.c',
      [
        '#include <time.h>',
        'int git_socket_stream__connect_timeout = 0;',
        'if (timeout && (error = set_nonblocking(socket)) < 0)',
        'error = connect(socket, address, address_len);',
        'error = p_poll(&fd, 1, timeout);',
        'if (error == GIT_TIMEOUT)\n\t\t\tbreak;',
        'if (s == INVALID_SOCKET) {\n\t\tif (error == GIT_TIMEOUT)',
        'if (st->parent.timeout && !st->parent.connect_timeout &&',
        'static ssize_t socket_write(',
        'static ssize_t socket_read(',
        'static int socket_close(git_stream *stream)',
      ].join('\n'),
    ],
    ['include/git2/sys/stream.h', 'GIT_BEGIN_DECL'],
    ['src/libgit2/stream.h', 'return st->close(st);'],
    ['include/git2.h', 'header'],
    ['COPYING', 'license'],
  ]) {
    const pathOnDisk = join(source, path)
    await mkdir(dirname(pathOnDisk), { recursive: true })
    await writeFile(pathOnDisk, content)
  }
  const archive = join(directory, 'source.tar.gz')
  execFileSync('tar', ['-czf', archive, '-C', directory, 'libgit2-1.9.7'])
  return { archive, sha256: await checksum(archive) }
}

function createBuildTool(failAt) {
  const calls = []
  let installPrefix
  const runTool = (command, args, options) => {
    calls.push([command, [...args]])
    if (command === 'tar') {
      execFileSync(command, args, options)
      return { status: 0, stdout: '', stderr: '' }
    }
    if (command === 'xcrun') {
      if (args.includes('--show-sdk-path')) return { status: 0, stdout: '/fake/sdk', stderr: '' }
      if (args.includes('--show-sdk-version')) return { status: 0, stdout: '26.2', stderr: '' }
      if (args.includes('--find')) return { status: 0, stdout: '/fake/clang', stderr: '' }
    }
    if (command === '/fake/clang') return { status: 0, stdout: 'Apple clang 17', stderr: '' }
    if (command === 'xcodebuild') return { status: 0, stdout: 'Xcode 26.2', stderr: '' }
    if (command === 'cmake' && args[0] === '--version')
      return { status: 0, stdout: 'cmake version 4.0', stderr: '' }
    if (command === 'cmake' && args[0] === '--install') {
      if (!installPrefix) throw new Error('Install requires a configured prefix')
      const prefix = installPrefix
      for (const [path, content] of contents) {
        const target = join(prefix, path)
        mkdirSync(dirname(target), { recursive: true, mode: 0o755 })
        writeFileSync(target, content)
      }
      return { status: failAt === 'install' ? 1 : 0, stdout: '', stderr: 'install failed' }
    }
    if (command === 'cmake' && args[0] === '--build' && failAt === 'build')
      return { status: 1, stdout: '', stderr: 'build failed' }
    if (command === 'cmake' && args[0] === '-S') {
      const prefixOption = args.find((arg) => arg.startsWith('-DCMAKE_INSTALL_PREFIX='))
      if (!prefixOption) throw new Error('Configuration requires an install prefix')
      installPrefix = prefixOption.slice('-DCMAKE_INSTALL_PREFIX='.length)
      return { status: 0, stdout: '', stderr: '' }
    }
    if (command === 'cmake' && args[0] === '--build') return { status: 0, stdout: '', stderr: '' }
    throw new Error(`Unexpected tool invocation: ${command} ${args.join(' ')}`)
  }
  return { runTool, calls }
}

async function checksum(path) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

test('a cold simulator build creates a validated install that is reused, and rebuild succeeds', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), 'holi-libgit2-cold-'))
  t.onTestFinished(() => rm(temporary, { recursive: true, force: true }))
  const mobile = join(temporary, 'mobile')
  await mkdir(mobile, { recursive: true })
  const { archive, sha256 } = await createSourceArchive(temporary)
  const { runTool, calls } = createBuildTool()
  const options = {
    root: mobile,
    sourceUrl: 'fixture://libgit2',
    sourceSha256: sha256,
    downloadArchive: async (_url, destination) =>
      await writeFile(destination, await readFile(archive)),
    runTool,
  }

  await buildLibgit2(options)
  const install = join(mobile, '.native-deps/libgit2-1.9.7-iphonesimulator/install')
  const receiptPath = join(install, '.holi-cache-receipt.json')
  expect(JSON.parse(await readFile(receiptPath, 'utf8')).files).toHaveLength(contents.size)
  await rm(join(mobile, 'App_Resources/iOS/libgit2'), { recursive: true })
  calls.length = 0
  await buildLibgit2(options)
  expect(calls.some(([command, args]) => command === 'cmake' && args[0] !== '--version')).toBe(
    false,
  )
  expect(await readFile(join(mobile, 'App_Resources/iOS/libgit2/libgit2.a'), 'utf8')).toBe(
    contents.get('lib/libgit2.a'),
  )

  calls.length = 0
  await buildLibgit2({ ...options, args: ['--rebuild'] })
  expect(calls.some(([command, args]) => command === 'cmake' && args[0] === '--build')).toBe(true)
  expect(await readFile(receiptPath, 'utf8')).toContain('identityHash')
})

test.each(['build', 'install'])(
  'a partial %s failure never leaves a reusable receipt',
  async (failure) => {
    const temporary = await mkdtemp(join(tmpdir(), 'holi-libgit2-partial-'))
    try {
      const mobile = join(temporary, 'mobile')
      await mkdir(mobile, { recursive: true })
      const { archive, sha256 } = await createSourceArchive(temporary)
      const { runTool } = createBuildTool(failure)
      const options = {
        root: mobile,
        sourceUrl: 'fixture://libgit2',
        sourceSha256: sha256,
        downloadArchive: async (_url, destination) =>
          await writeFile(destination, await readFile(archive)),
        runTool,
      }
      await expect(buildLibgit2(options)).rejects.toThrow()
      const receiptPath = join(
        mobile,
        '.native-deps/libgit2-1.9.7-iphonesimulator/install/.holi-cache-receipt.json',
      )
      expect(await readFile(receiptPath, 'utf8').catch(() => null)).toBe(null)
      await expect(buildLibgit2(options)).rejects.toThrow()
      expect(await readFile(receiptPath, 'utf8').catch(() => null)).toBe(null)
      const { runTool: succeedingTool } = createBuildTool()
      await buildLibgit2({ ...options, runTool: succeedingTool })
      expect(await readFile(receiptPath, 'utf8')).toContain('identityHash')
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  },
)
