import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { nativePlatform } from '../../../scripts/claude-compatibility.mjs'
import { claudeNativeTuiProvenance } from '../../../scripts/claude-native-tui-provenance.mjs'
import { prepareProductionClaude, stageProductionClaude } from './production-app-claude.mjs'

const roots = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function stageFixture(binary = '#!/bin/sh\nexit 0\n') {
  const root = await mkdtemp(join(tmpdir(), 'claude-acceptance-'))
  roots.push(root)
  await chmod(root, 0o700)
  const nativeName = `claude-code-${nativePlatform()}`
  let invocation
  const staged = await stageProductionClaude({
    root,
    run: async (command, args, options) => {
      invocation = { command, args, options }
      const packages = join(root, 'claude-install', 'node_modules', '@anthropic-ai')
      const wrapper = join(packages, 'claude-code')
      const native = join(packages, nativeName)
      await mkdir(join(wrapper, 'bin'), { recursive: true })
      await mkdir(native, { recursive: true })
      await writeFile(
        join(wrapper, 'package.json'),
        JSON.stringify({
          name: '@anthropic-ai/claude-code',
          version: '2.1.319',
          bin: { claude: 'bin/claude.exe' },
        }),
      )
      await writeFile(
        join(native, 'package.json'),
        JSON.stringify({
          name: `@anthropic-ai/${nativeName}`,
          version: '2.1.319',
          os: [process.platform],
          cpu: [process.arch],
        }),
      )
      await writeFile(
        join(native, process.platform === 'win32' ? 'claude.exe' : 'claude'),
        binary,
        { mode: 0o700 },
      )
      await writeFile(
        join(root, 'claude-install', 'package-lock.json'),
        JSON.stringify({
          packages: {
            'node_modules/@anthropic-ai/claude-code': {
              version: '2.1.319',
              resolved:
                'https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.319.tgz',
              integrity: 'sha512-YQ==',
            },
            [`node_modules/@anthropic-ai/${nativeName}`]: {
              version: '2.1.319',
              resolved: `https://registry.npmjs.org/@anthropic-ai/${nativeName}/-/${nativeName}-2.1.319.tgz`,
              integrity: 'sha512-YQ==',
            },
          },
        }),
      )
    },
  })
  return { root, staged, invocation }
}

test(
  'Claude cleanup waits for a detached worker without stdin',
  { skip: process.platform !== 'linux', timeout: 15000 },
  async () => {
    const { root, staged } = await stageFixture(await readFile('/bin/bash'))
    const profile = join(root, 'profile')
    await mkdir(profile)
    const fixture = await prepareProductionClaude({
      root,
      profile: { profile },
      installation: staged.installation,
      baselineSha256: staged.baselineSha256,
      port: 0,
    })
    const worker = spawn(
      staged.executable,
      ['-c', 'exec 3<&0 0<&-; echo ready; read -r -u 3 line'],
      { detached: true, env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
    )
    const exited = once(worker, 'close')
    try {
      await Promise.race([
        once(worker.stdout, 'data'),
        exited.then(() => {
          throw new Error('worker exited before readiness')
        }),
      ])
      await assert.rejects(readlink('/proc/' + worker.pid + '/fd/0'), { code: 'ENOENT' })
      await assert.rejects(fixture.close(), /native or PTY processes remain/)
      const rows = await fixture.processBinding.list()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].pid, worker.pid)
      assert.match(rows[0].startTicks, /^[0-9]+$/)
      const probe = createServer()
      try {
        await assert.rejects(once(probe.listen(fixture.port, '127.0.0.1'), 'listening'), {
          code: 'EADDRINUSE',
        })
      } finally {
        if (probe.listening) probe.close()
      }
    } finally {
      try {
        worker.kill('SIGKILL')
        await exited
      } finally {
        await fixture.close()
      }
    }
    const replacement = createServer()
    await once(replacement.listen(fixture.port, '127.0.0.1'), 'listening')
    replacement.close()
  },
)

test('stages the pinned native Claude package without lifecycle scripts and verifies lock provenance', async () => {
  const { root, staged, invocation } = await stageFixture()
  assert.equal(invocation.command, 'npm')
  assert(invocation.args.includes('--ignore-scripts'))
  assert.equal(invocation.options.env.npm_config_ignore_scripts, 'true')
  assert.equal(staged.provenance.version, '2.1.319')
  assert.equal(staged.provenance.origin.verified, false)
  assert.match(staged.baselineSha256, /^[a-f0-9]{64}$/)
  assert(staged.executable.endsWith(process.platform === 'win32' ? 'claude.exe' : 'claude'))
  const reused = await stageProductionClaude({
    root,
    installation: staged.installation,
    baselineSha256: staged.baselineSha256,
  })
  assert.equal(reused.baselineSha256, staged.baselineSha256)
  await assert.rejects(
    stageProductionClaude({ root, installation: staged.installation }),
    /digest is required/,
  )
})

test('rejects a replaced provenance baseline even when it matches the changed installation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-acceptance-'))
  roots.push(root)
  await chmod(root, 0o700)
  const nativeName = `claude-code-${nativePlatform()}`
  const staged = await stageProductionClaude({
    root,
    run: async () => {
      const wrapper = join(root, 'claude-install', 'node_modules', '@anthropic-ai', 'claude-code')
      const native = join(root, 'claude-install', 'node_modules', '@anthropic-ai', nativeName)
      await mkdir(join(wrapper, 'bin'), { recursive: true })
      await mkdir(native, { recursive: true })
      await writeFile(
        join(wrapper, 'package.json'),
        JSON.stringify({
          name: '@anthropic-ai/claude-code',
          version: '2.1.319',
          bin: { claude: 'bin/claude.exe' },
        }),
      )
      await writeFile(
        join(native, 'package.json'),
        JSON.stringify({
          name: `@anthropic-ai/${nativeName}`,
          version: '2.1.319',
          os: [process.platform],
          cpu: [process.arch],
        }),
      )
      await writeFile(
        join(native, process.platform === 'win32' ? 'claude.exe' : 'claude'),
        'fixture',
        { mode: 0o700 },
      )
      await writeFile(
        join(root, 'claude-install', 'package-lock.json'),
        JSON.stringify({
          packages: {
            'node_modules/@anthropic-ai/claude-code': {
              version: '2.1.319',
              resolved:
                'https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.319.tgz',
              integrity: 'sha512-YQ==',
            },
            [`node_modules/@anthropic-ai/${nativeName}`]: {
              version: '2.1.319',
              resolved: `https://registry.npmjs.org/@anthropic-ai/${nativeName}/-/${nativeName}-2.1.319.tgz`,
              integrity: 'sha512-YQ==',
            },
          },
        }),
      )
    },
  })
  const manifest = join(
    staged.installation,
    'node_modules',
    '@anthropic-ai',
    'claude-code',
    'package.json',
  )
  await writeFile(
    manifest,
    JSON.stringify({
      name: '@anthropic-ai/claude-code',
      version: '2.1.319',
      bin: { claude: 'bin/claude.exe' },
      changed: true,
    }),
  )
  const baselinePath = join(root, 'claude-provenance-baseline.json')
  await assert.rejects(
    stageProductionClaude({
      root,
      installation: staged.installation,
      baselineSha256: staged.baselineSha256,
    }),
    /staged provenance differs from original baseline/,
  )
  const changedProvenance = await claudeNativeTuiProvenance(staged.installation, {
    requireRegistryLock: true,
  })
  await writeFile(baselinePath, JSON.stringify(changedProvenance), { mode: 0o600 })
  await assert.rejects(
    stageProductionClaude({
      root,
      installation: staged.installation,
      baselineSha256: staged.baselineSha256,
    }),
    /differs from original digest/,
  )
})

test('rejects a Claude package whose installation is absent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-acceptance-'))
  roots.push(root)
  await chmod(root, 0o700)
  await assert.rejects(
    stageProductionClaude({
      root,
      installation: join(root, 'missing-install'),
      run: async () => {},
    }),
  )
})
