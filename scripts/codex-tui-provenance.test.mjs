import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { verifyCodexTuiProvenance } from './codex-tui-provenance.mjs'

async function installation(t, platform = 'darwin', arch = 'arm64') {
  const root = await mkdtemp(join(tmpdir(), 'holi-tui-package-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const packageRoot = join(root, 'node_modules/@openai/codex')
  const platformPackage = `@openai/codex-${platform}-${arch}`
  const nativeRoot = join(root, 'node_modules', platformPackage)
  const triple =
    platform === 'darwin'
      ? arch === 'arm64'
        ? 'aarch64-apple-darwin'
        : 'x86_64-apple-darwin'
      : arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : 'x86_64-unknown-linux-musl'
  const executable = join(nativeRoot, `vendor/${triple}/bin/codex`)
  const platformVersion = `0.166.0-${platform}-${arch}`
  await mkdir(join(packageRoot, 'bin'), { recursive: true })
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(
    join(packageRoot, 'package.json'),
    JSON.stringify({
      name: '@openai/codex',
      version: '0.166.0',
      optionalDependencies: { [platformPackage]: `npm:@openai/codex@${platformVersion}` },
    }),
  )
  await writeFile(join(packageRoot, 'bin/codex.js'), 'synthetic package launcher')
  await writeFile(
    join(nativeRoot, 'package.json'),
    JSON.stringify({ name: '@openai/codex', version: platformVersion }),
  )
  const bytes = Buffer.alloc(64)
  if (platform === 'darwin') Buffer.from('cffaedfe', 'hex').copy(bytes)
  else {
    Buffer.from('7f454c46', 'hex').copy(bytes)
    bytes[4] = 2
    bytes[5] = 1
    bytes.writeUInt16LE(2, 16)
    bytes.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  }
  await writeFile(executable, bytes)
  await chmod(executable, 0o700)
  return { root, packageRoot, executable, bytes }
}

test('synthetic package layout binds the native payload, not its launcher', async (t) => {
  const fixture = await installation(t)
  const result = verifyCodexTuiProvenance(fixture.root, { platform: 'darwin', arch: 'arm64' })
  assert.equal(result.executable, await realpath(fixture.executable))
  assert.equal(result.executableSha256, createHash('sha256').update(fixture.bytes).digest('hex'))
  assert.notEqual(result.executableSha256, result.launcherSha256)
})

test('Linux provenance validates an ELF executable for the selected architecture', async (t) => {
  const fixture = await installation(t, 'linux', 'x64')
  const result = verifyCodexTuiProvenance(fixture.root, { platform: 'linux', arch: 'x64' })
  assert.equal(result.executable, await realpath(fixture.executable))
  assert.equal(result.platformPackage, '@openai/codex-linux-x64')
  assert.equal(result.executableSha256, createHash('sha256').update(fixture.bytes).digest('hex'))
})

test('wrong pinned package and wrapper-only payloads are rejected', async (t) => {
  const fixture = await installation(t)
  await writeFile(fixture.executable, '#!/usr/bin/env node\n')
  assert.throws(() => verifyCodexTuiProvenance(fixture.root, { platform: 'darwin', arch: 'arm64' }))
  await writeFile(fixture.executable, fixture.bytes)
  await writeFile(
    join(fixture.packageRoot, 'package.json'),
    JSON.stringify({ name: '@openai/codex', version: '0.169.0' }),
  )
  assert.throws(() => verifyCodexTuiProvenance(fixture.root, { platform: 'darwin', arch: 'arm64' }))
})

test('a platform executable symlink cannot escape the owned installation', async (t) => {
  const fixture = await installation(t)
  const other = await mkdtemp(join(tmpdir(), 'holi-tui-foreign-test-'))
  t.after(() => rm(other, { recursive: true, force: true }))
  const foreign = join(other, 'payload')
  await writeFile(foreign, fixture.bytes)
  await chmod(foreign, 0o700)
  await rm(fixture.executable)
  await symlink(foreign, fixture.executable)
  assert.throws(() => verifyCodexTuiProvenance(fixture.root, { platform: 'darwin', arch: 'arm64' }))
})
