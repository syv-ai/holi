import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { openRepo } from '../src/main/git'
import { createSubscriptionReceipts } from '../src/main/vault/subscription-receipts'

const exec = promisify(execFile)
let root: string

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function repository(text = 'first\n', objectFormat = 'sha1') {
  root = await mkdtemp(join(tmpdir(), 'subscription-receipt-'))
  await exec('git', ['init', `--object-format=${objectFormat}`, '-b', 'main', root])
  for (const [key, value] of Object.entries({
    'user.name': 'Test',
    'user.email': 'test@example.invalid',
    'commit.gpgsign': 'false',
  }))
    await exec('git', ['-C', root, 'config', key, value])
  await mkdir(join(root, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes/a.md'), text)
  await exec('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/test/vault.git'])
  await commit()
  return openRepo(root)
}

async function commit() {
  await exec('git', ['-C', root, 'add', '-A'])
  await exec('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'update'])
}

const remote = 'test/vault'

describe('subscription display receipts', () => {
  it('returns readable text without acknowledging it, and binds proof to captured commit', async () => {
    const repo = await repository()
    const scope = { path: 'notes', baseline: await repo.head() }
    const receipts = createSubscriptionReceipts()
    const valid = () => true
    const initial = await receipts.capture({
      repo,
      root,
      remote,
      path: 'notes/a.md',
      scope,
      valid,
    })
    expect(initial.text).toBe('first\n')
    expect(initial.receipt).toBeTruthy()

    await writeFile(join(root, 'notes/a.md'), 'second\n')
    await commit()
    const captured = receipts.consume(initial.receipt!, {
      remote,
      root,
      path: 'notes/a.md',
      scope: JSON.stringify(scope),
    })
    expect(captured?.revision).toBeTruthy()
    expect(await repo.show(captured!.revision, 'notes/a.md')).toBe('first\n')
    expect(
      receipts.consume(initial.receipt!, {
        remote,
        root,
        path: 'notes/a.md',
        scope: JSON.stringify(scope),
      }),
    ).toBeNull()
  })

  it('issues proof for committed empty text and refuses a replacement object at the same path', async () => {
    const repo = await repository('')
    const scope = { path: 'notes', baseline: await repo.head() }
    const receipts = createSubscriptionReceipts()
    const args = { repo, root, remote, path: 'notes/a.md', scope, valid: () => true }
    const empty = await receipts.capture(args)
    expect(empty).toMatchObject({ text: '', receipt: expect.any(String) })

    await writeFile(join(root, 'notes/a.md'), 'replacement\n')
    await commit()
    const replacementSha = await repo.head()
    await exec('git', ['-C', root, 'reset', '--hard', scope.baseline!])
    await writeFile(join(root, 'notes/a.md'), 'replacement\n')
    await exec('git', ['-C', root, 'replace', scope.baseline!, replacementSha!])
    const replacement = await receipts.capture(args)
    expect(replacement.text).toBe('replacement\n')
    expect(replacement.receipt).toBeNull()
  })

  it('returns readable text without proof when baseline history or repository objects are unavailable', async () => {
    const repo = await repository()
    const receipts = createSubscriptionReceipts()
    const args = { repo, root, remote, path: 'notes/a.md', valid: () => true }
    expect(
      await receipts.capture({ ...args, scope: { path: 'notes', baseline: 'a'.repeat(40) } }),
    ).toEqual({ text: 'first\n', receipt: null, revision: null })
    const baseline = await repo.head()
    await rm(join(root, '.git'), { recursive: true, force: true })
    expect(await receipts.capture({ ...args, scope: { path: 'notes', baseline } })).toEqual({
      text: 'first\n',
      receipt: null,
      revision: null,
    })
    await rm(join(root, 'notes/a.md'))
    await expect(receipts.capture({ ...args, scope: null })).rejects.toThrow()
  })

  it('fingerprints committed binary content larger than one mebibyte without decoding it', async () => {
    const repo = await repository()
    const bytes = Buffer.alloc(2 * 1024 * 1024)
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
    await writeFile(join(root, 'notes/blob.bin'), bytes)
    await commit()
    const scope = { path: 'notes', baseline: await repo.head() }
    const receipts = createSubscriptionReceipts()
    const captured = await receipts.captureFingerprint({
      repo,
      root,
      remote,
      path: 'notes/blob.bin',
      scope,
      valid: () => true,
    })
    expect(captured.fingerprint).toBeTruthy()
    expect(captured.receipt).toBeTruthy()
    await writeFile(join(root, 'notes/blob.bin'), Buffer.alloc(bytes.length, 7))
    const dirty = await receipts.captureFingerprint({
      repo,
      root,
      remote,
      path: 'notes/blob.bin',
      scope,
      valid: () => true,
    })
    expect(dirty.receipt).toBeNull()
  })

  it('distinguishes invalid UTF-8 bytes that decode to identical text', async () => {
    const repo = await repository()
    const path = 'notes/raw.bin'
    const first = Buffer.from([0xff, 0x00])
    const later = Buffer.from([0xfe, 0x00])
    expect(first.toString('utf8')).toBe(later.toString('utf8'))
    await writeFile(join(root, path), first)
    await commit()
    const receipts = createSubscriptionReceipts()
    const args = {
      repo,
      root,
      remote,
      path,
      scope: { path: 'notes', baseline: await repo.head() },
      valid: () => true,
    }
    const captured = await receipts.captureFingerprint(args)
    expect(captured.receipt).toBeTruthy()
    await writeFile(join(root, path), later)
    const dirty = await receipts.captureFingerprint(args)
    expect(dirty.fingerprint).not.toBe(captured.fingerprint)
    expect(dirty.receipt).toBeNull()
  })

  it('proves content in a SHA-256 Git repository', async () => {
    const repo = await repository('sha256 content\n', 'sha256')
    const receipts = createSubscriptionReceipts()
    const revision = await repo.head()
    const captured = await receipts.captureFingerprint({
      repo,
      root,
      remote,
      path: 'notes/a.md',
      scope: { path: 'notes', baseline: revision },
      valid: () => true,
    })
    expect(captured).toMatchObject({ receipt: expect.any(String), revision })
  })

  it.each(['120000', '160000'])(
    'refuses historical non-regular file mode %s even with regular working content',
    async (mode) => {
      const repo = await repository()
      const scope = { path: 'notes', baseline: await repo.head() }
      const oid = (
        await exec('git', ['-C', root, 'rev-parse', mode === '160000' ? 'HEAD' : 'HEAD:notes/a.md'])
      ).stdout.trim()
      await exec('git', ['-C', root, 'update-index', '--cacheinfo', `${mode},${oid},notes/a.md`])
      await exec('git', [
        '-C',
        root,
        '-c',
        'core.hooksPath=/dev/null',
        'commit',
        '-m',
        'nonregular',
      ])
      const captured = await createSubscriptionReceipts().captureFingerprint({
        repo,
        root,
        remote,
        path: 'notes/a.md',
        scope,
        valid: () => true,
      })
      expect(captured.receipt).toBeNull()
    },
  )

  it('refuses protected, missing, directory and symlink display paths', async () => {
    const repo = await repository()
    const receipts = createSubscriptionReceipts()
    const args = {
      repo,
      root,
      remote,
      scope: { path: '', baseline: await repo.head() },
      valid: () => true,
    }
    await symlink('a.md', join(root, 'notes/link.bin'))
    for (const path of [
      '.env',
      '.holi/settings/app.yaml',
      'notes/private.local.bin',
      'node_modules/file.bin',
      'missing.bin',
      'notes',
      'notes/link.bin',
    ]) {
      await expect(receipts.captureFingerprint({ ...args, path })).rejects.toThrow()
    }
  })

  it('retires binary proof when its context changes and never issues unsubscribed proof', async () => {
    const repo = await repository()
    const receipts = createSubscriptionReceipts()
    let live = true
    const scope = { path: 'notes', baseline: await repo.head() }
    const args = { repo, root, remote, path: 'notes/a.md', scope, valid: () => live }
    const captured = await receipts.captureFingerprint(args)
    expect(captured.receipt).toBeTruthy()
    live = false
    expect(
      receipts.consume(captured.receipt!, {
        remote,
        root,
        path: args.path,
        scope: JSON.stringify(scope),
      }),
    ).toBeNull()
    expect((await receipts.captureFingerprint(args)).receipt).toBeNull()
    live = true
    expect((await receipts.captureFingerprint({ ...args, scope: null })).receipt).toBeNull()
  })

  it('does not issue proof for dirty, unsubscribed, or invalidated display context', async () => {
    const repo = await repository('committed\n')
    const scope = { path: 'notes', baseline: await repo.head() }
    const receipts = createSubscriptionReceipts()
    const args = { repo, root, remote, path: 'notes/a.md', valid: () => true }
    await writeFile(join(root, 'notes/a.md'), 'dirty\n')
    expect((await receipts.capture({ ...args, scope })).receipt).toBeNull()
    expect((await receipts.capture({ ...args, scope: null })).receipt).toBeNull()
    expect((await receipts.capture({ ...args, scope, valid: () => false })).receipt).toBeNull()
  })
})
