import { existsSync, mkdirSync, renameSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMdxConsentStore, withMdxConsentQuit } from '../src/main/mdx-consent'
import { createMdxAdmission } from '../src/main/mdx-admission'

const storage = vi.hoisted(() => ({
  syncDirectory: undefined as ((sync: () => Promise<void>) => Promise<void>) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args)
      if (storage.syncDirectory && (await handle.stat()).isDirectory()) {
        const sync = handle.sync.bind(handle)
        handle.sync = () => storage.syncDirectory?.(sync) ?? sync()
      }
      return handle
    },
  }
})

const refuseDirectoryFlush = () =>
  Promise.reject(Object.assign(new Error('I/O error'), { code: 'EIO' }))

let dir: string
let file: string
let scope: Parameters<ReturnType<typeof createMdxConsentStore>['grant']>[0]
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-mdx-consent-'))
  file = join(dir, 'consent.json')
  scope = {
    origin: 'https://packages.example',
    root: join(dir, 'vault'),
    remote: 'octocat/notes',
    accountId: '123',
  }
})
afterEach(async () => {
  storage.syncDirectory = undefined
  await rm(dir, { recursive: true, force: true })
})

it('keeps admission paused when a retry refuses after uncertain teardown', async () => {
  const admission = createMdxAdmission()
  let drains = 0
  const consent = {
    drain: async () => {
      drains += 1
    },
  }
  const quit = (proceed: () => Promise<boolean>) =>
    admission.quit({ consent, reportBlocked: async () => {}, proceed })

  await expect(quit(async () => false)).resolves.toBe(false)
  expect(admission.isPaused()).toBe(false)

  await expect(
    quit(async () => {
      throw new Error('plugin stop failed')
    }),
  ).rejects.toThrow('plugin stop failed')
  expect(admission.isPaused()).toBe(true)

  await expect(quit(async () => false)).resolves.toBe(false)
  expect(drains).toBe(3)
  expect(admission.isPaused()).toBe(true)
})

it.each([
  ['successful teardown', true],
  ['non-destructive refusal', false],
] as const)('keeps admission state correct after %s', async (_label, accepted) => {
  let admitted = true
  const quit = withMdxConsentQuit({
    consent: { drain: async () => {} },
    pauseAdmission: () => {
      admitted = false
    },
    resumeAdmission: () => {
      admitted = true
    },
    reportBlocked: async () => {},
    proceed: async () => accepted,
  })

  await expect(quit).resolves.toBe(accepted)
  expect(admitted).toBe(!accepted)
})

it('keeps admission paused when teardown throws because it may be partial', async () => {
  let admitted = true
  const failure = new Error('cleanup unconfirmed')
  const quit = withMdxConsentQuit({
    consent: { drain: async () => {} },
    pauseAdmission: () => {
      admitted = false
    },
    resumeAdmission: () => {
      admitted = true
    },
    reportBlocked: async () => {},
    proceed: async () => {
      throw failure
    },
  })

  await expect(quit).rejects.toBe(failure)
  expect(admitted).toBe(false)
})

it('reopens a grant only for the exact vault root, remote, account and HTTPS origin', async () => {
  const store = createMdxConsentStore(file)
  await store.grant(scope)
  const foreign = {
    origin: 'https://foreign.example',
    root: join(dir, 'absent-vault'),
    remote: 'someone/other',
    accountId: '456',
  }
  await store.grant(foreign)
  const reopened = createMdxConsentStore(file)
  expect(await reopened.allows(foreign)).toBe(true)
  expect(await reopened.listGrants(scope)).toEqual({
    complete: true,
    grants: [{ origin: scope.origin }],
  })
  expect(await reopened.allows({ ...scope })).toBe(true)
  for (const changed of [
    { root: join(dir, 'another-clone') },
    { remote: 'octocat/other-notes' },
    { accountId: '456' },
    { origin: 'https://cdn.example' },
  ]) {
    expect(await reopened.allows({ ...scope, ...changed })).toBe(false)
  }

  for (const origin of [
    'http://packages.example',
    'https://user@packages.example',
    'https://packages.example/dependency',
    'https://packages.example:8443',
    'https://*.packages.example',
  ]) {
    await expect(reopened.grant({ ...scope, origin })).rejects.toThrow()
  }
  expect(await reopened.allows(scope)).toBe(true)
})

it('denies missing, corrupt, and malformed state, even beside a valid entry', async () => {
  const store = createMdxConsentStore(file)
  const saved: (typeof scope)[] = []
  store.onSavedApproval((approval) => saved.push(approval))
  expect(await store.allows(scope)).toBe(false)
  const invalid = [
    { accountId: 123 },
    { accountId: '0' },
    { accountId: '0123' },
    { accountId: '123\n' },
    { accountId: '9007199254740992' },
    { root: 'vault' },
    { root: `${scope.root}${sep}.${sep}folder` },
    { root: `${scope.root}${sep}..${sep}vault` },
    { root: `${scope.root}${sep}` },
    { root: `${scope.root}\0` },
    { remote: 'Octocat/notes' },
    { remote: 'https://github.com/octocat/notes.git' },
    { remote: 'octocat/.' },
    { origin: `${scope.origin}/` },
    { origin: `${scope.origin}:8443` },
    { origin: 'https://*.example' },
  ]
  for (const text of [
    '{',
    JSON.stringify({ version: 3, grants: [scope] }),
    ...invalid.map((fields) =>
      JSON.stringify({ version: 2, grants: [scope, { ...scope, ...fields }] }),
    ),
  ]) {
    await writeFile(file, text)
    expect(await store.allows(scope)).toBe(false)
    expect(await store.listGrants(scope)).toEqual({ complete: false, grants: [] })
  }
  await expect(store.grant(scope)).rejects.toThrow()
  expect(saved).toEqual([])
})

it('requires fresh approval when reopening diagnostics-only grants', async () => {
  await writeFile(file, JSON.stringify({ version: 1, grants: [scope] }))
  const store = createMdxConsentStore(file)
  expect(await store.allows(scope)).toBe(false)
  expect(await store.listGrants(scope)).toEqual({ complete: true, grants: [] })

  await store.grant(scope)
  expect(await createMdxConsentStore(file).allows(scope)).toBe(true)
  await store.revoke(scope)
  expect(await createMdxConsentStore(file).allows(scope)).toBe(false)
})

it('denies every grant when one otherwise valid record contains malformed UTF-8', async () => {
  const store = createMdxConsentStore(file)
  const foreign = { ...scope, root: join(dir, 'bad-\ufffd-vault'), origin: 'https://cdn.example' }
  const text = JSON.stringify({ version: 2, grants: [scope, foreign] })
  await writeFile(file, text)
  expect(await store.allows(scope)).toBe(true)
  expect(await store.allows(foreign)).toBe(true)

  // An invalid UTF-8 byte would silently turn back into the same legal path if
  // readFile decoded the whole JSON document using replacement characters.
  const [before, after] = text.split('\ufffd')
  await writeFile(
    file,
    Buffer.concat([Buffer.from(before!), Buffer.from([0xff]), Buffer.from(after!)]),
  )
  expect(await store.allows(scope)).toBe(false)
  expect(await store.allows(foreign)).toBe(false)
  expect(await store.listGrants(scope)).toEqual({ complete: false, grants: [] })
})

it('allows canonical Windows drive and UNC paths but denies mixed files with malformed components', async () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const store = createMdxConsentStore(file)
    const control = { ...scope, root: 'C:\\old\\vault' }
    const save = (grants: (typeof scope)[]) =>
      writeFile(file, JSON.stringify({ version: 2, grants }))
    for (const root of [
      'C:\\',
      '\\\\server\\share\\',
      '\\\\server\\share\\old\\vault',
      control.root,
    ]) {
      const grant = { ...scope, root }
      await save([grant])
      expect(await store.allows(grant), root).toBe(true)
    }

    for (const [anchor, part] of [
      ['C:\\old\\', 'bad\x01name'],
      ['C:\\old\\', 'bad\x1fname'],
      ['C:\\old\\', 'bad\x7fname'],
      ['C:\\old\\', 'cOn'],
      ['C:\\old\\', 'CONIN$'],
      ['C:\\old\\', 'conout$.txt'],
      ['C:\\old\\', 'PrN.txt'],
      ['C:\\old\\', 'AUX .txt'],
      ['C:\\old\\', 'Nul.tar.gz'],
      ['C:\\old\\', 'COM1'],
      ['C:\\old\\', 'lpt9.mdx'],
      ['C:\\old\\', 'COM¹.txt'],
      ['C:\\old\\', 'LPT²'],
      ['C:\\old\\', 'folder.'],
      ['C:\\old\\', 'folder '],
      ['C:\\old\\', 'file:stream'],
      ['C:\\old\\', 'file?name'],
      ['\\\\server\\share\\', 'LPT3.txt'],
    ]) {
      const malformed = { ...scope, root: `${anchor}${part}\\vault` }
      await save([control, malformed])
      expect(await store.allows(control), malformed.root).toBe(false)
    }
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

// A readable file in a non-writable directory exercises the actual write failure.
// Windows chmod and POSIX root do not enforce this fixture's directory permissions.
it.skipIf(process.getuid === undefined || process.getuid() === 0)(
  'denies failed grants and revocations even when the previous file survives',
  async () => {
    const revoked = { ...scope, origin: 'https://cdn.example' }
    const store = createMdxConsentStore(file)
    await store.grant(revoked)

    await chmod(dir, 0o500)
    try {
      await expect(store.grant(scope)).rejects.toThrow()
      await expect(store.revoke(revoked)).rejects.toThrow()
      await expect(store.drain()).rejects.toThrow()
    } finally {
      await chmod(dir, 0o700)
    }

    const reopened = createMdxConsentStore(file)
    expect(await reopened.allows(scope)).toBe(false)
    expect(await reopened.allows(revoked)).toBe(true)
    expect(await store.allows(scope)).toBe(false)
    expect(await store.allows(revoked)).toBe(false)
    expect(await store.listGrants(scope)).toEqual({
      complete: true,
      grants: [{ origin: revoked.origin, revocationPending: true }],
    })

    await expect(store.grant(revoked)).rejects.toThrow()
    await store.grant(scope)
    expect(await store.allows(scope)).toBe(true)
    expect(await store.allows(revoked)).toBe(false)
    await store.revoke(revoked)
    expect(await store.listGrants(scope)).toEqual({
      complete: true,
      grants: [{ origin: scope.origin }],
    })
    expect(await createMdxConsentStore(file).allows(revoked)).toBe(false)
  },
)

it.skipIf(process.platform === 'win32')(
  'keeps a revocation pending until the replacement is durable, even after the grant disappears from disk',
  async () => {
    const store = createMdxConsentStore(file)
    await store.grant(scope)
    const saved: (typeof scope)[] = []
    store.onRevocationSaved((removed) => saved.push(removed))

    storage.syncDirectory = refuseDirectoryFlush
    await expect(store.revoke(scope)).rejects.toThrow()
    expect(await createMdxConsentStore(file).listGrants(scope)).toEqual({
      complete: true,
      grants: [],
    })
    expect(await store.allows(scope)).toBe(false)
    expect(await store.listGrants(scope)).toEqual({
      complete: true,
      grants: [{ origin: scope.origin, revocationPending: true }],
    })
    await expect(store.grant(scope)).rejects.toThrow()
    expect(saved).toEqual([])

    const blocked: unknown[] = []
    let proceeded = false
    const quit = () =>
      withMdxConsentQuit({
        consent: store,
        pauseAdmission() {},
        resumeAdmission() {},
        async reportBlocked(error) {
          blocked.push(error)
        },
        async proceed() {
          expect(saved).toEqual([scope])
          expect(await createMdxConsentStore(file).allows(scope)).toBe(false)
          proceeded = true
          return true
        },
      })
    expect(await quit()).toBe(false)
    expect(blocked).toHaveLength(1)
    expect(proceeded).toBe(false)
    expect(saved).toEqual([])

    storage.syncDirectory = undefined
    expect(await quit()).toBe(true)
    expect(proceeded).toBe(true)
    expect(await store.listGrants(scope)).toEqual({ complete: true, grants: [] })
  },
)

it.skipIf(process.platform === 'win32')(
  'does not expose an approval after a post-rename durability failure, even on reopen',
  async () => {
    const store = createMdxConsentStore(file)
    const kept = { ...scope, origin: 'https://cdn.example' }
    await store.grant(kept)
    const saved: (typeof scope)[] = []
    store.onSavedApproval((approval) => saved.push(approval))

    // Both the approval and its rollback hit the same directory flush failure.
    storage.syncDirectory = refuseDirectoryFlush
    await expect(store.grant(scope)).rejects.toThrow()
    expect(saved).toEqual([])
    expect(await store.allows(scope)).toBe(false)
    const reopened = createMdxConsentStore(file)
    expect(await reopened.allows(scope)).toBe(false)
    expect(await reopened.allows(kept)).toBe(true)
    await expect(store.drain()).rejects.toThrow()

    storage.syncDirectory = undefined
    await store.drain()
    await store.grant(scope)
    expect(saved).toEqual([scope])
    expect(await reopened.allows(scope)).toBe(true)
  },
)

it.skipIf(process.platform === 'win32')(
  'rolls back an approval if the owner retires while the replacement is being flushed',
  async () => {
    const store = createMdxConsentStore(file)
    const lifetime = new AbortController()
    const saved: (typeof scope)[] = []
    store.onSavedApproval((approval) => saved.push(approval))
    let entered!: () => void
    const flushing = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const wait = new Promise<void>((resolve) => {
      release = resolve
    })
    storage.syncDirectory = async (sync) => {
      entered()
      await wait
      await sync()
    }
    const approval = store.grant(scope, () => !lifetime.signal.aborted)
    try {
      await Promise.race([flushing, approval])
      expect(saved).toEqual([])
      lifetime.abort()
    } finally {
      release()
    }
    await expect(approval).rejects.toThrow()
    expect(saved).toEqual([])
    expect(await store.listGrants(scope)).toEqual({ complete: true, grants: [] })
    expect(await createMdxConsentStore(file).allows(scope)).toBe(false)
  },
)

it('publishes only saved removals, even when a drain partially succeeds', async () => {
  const store = createMdxConsentStore(file)
  const alsoRevoked = { ...scope, origin: 'https://cdn.example', accountId: '456' }
  const kept = { ...scope, accountId: '789' }
  for (const grant of [scope, alsoRevoked, kept]) await store.grant(grant)
  const backup = `${file}.backup`
  const saved: (typeof scope)[] = []
  const stop = store.onRevocationSaved((removed) => {
    saved.push(removed)
    if (saved.length === 1) {
      // Storage fails again as soon as one removal is published.
      renameSync(file, backup)
      mkdirSync(file)
    }
  })
  await rename(file, backup)
  await mkdir(file)
  await expect(store.revoke(scope)).rejects.toThrow()
  await expect(store.revoke(alsoRevoked)).rejects.toThrow()
  await expect(store.drain()).rejects.toThrow()
  expect(saved).toEqual([])
  await rm(file, { recursive: true })
  await rename(backup, file)

  await expect(store.drain()).rejects.toThrow()
  expect(saved).toHaveLength(1)
  await rm(file, { recursive: true })
  await rename(backup, file)
  for (const revoked of [scope, alsoRevoked]) {
    const published = saved.some(({ origin }) => origin === revoked.origin)
    expect(await createMdxConsentStore(file).allows(revoked)).toBe(!published)
    expect(await store.allows(revoked)).toBe(false)
    expect(await store.listGrants(revoked)).toEqual({
      complete: true,
      grants: published ? [] : [{ origin: revoked.origin, revocationPending: true }],
    })
  }
  await expect(store.drain()).resolves.toBeUndefined()
  expect(saved).toHaveLength(2)
  expect(saved).toEqual(expect.arrayContaining([scope, alsoRevoked]))
  stop()
  const reopened = createMdxConsentStore(file)
  for (const revoked of [scope, alsoRevoked]) {
    expect(await store.allows(revoked)).toBe(false)
    expect(await reopened.allows(revoked)).toBe(false)
  }
  expect(await reopened.allows(kept)).toBe(true)
})

it('notifies observers after publication and before queued reads can see the approval', async () => {
  const store = createMdxConsentStore(file)
  const saved: { approval: typeof scope; filePublished: boolean }[] = []
  const stop = store.onSavedApproval((approval) => {
    saved.push({ approval, filePublished: existsSync(file) })
  })
  const expected = [{ approval: scope, filePublished: true }]
  const approval = store.grant(scope)
  const access = store.allows(scope).then((allowed) => {
    expect(saved).toEqual(expected)
    expect(allowed).toBe(true)
  })
  const listing = store.listGrants(scope).then((list) => {
    expect(saved).toEqual(expected)
    expect(list).toEqual({ complete: true, grants: [{ origin: scope.origin }] })
  })
  await Promise.all([approval, access, listing])
  expect(await createMdxConsentStore(file).allows(scope)).toBe(true)

  stop()
  await store.grant({ ...scope, origin: 'https://cdn.example' })
  expect(saved).toEqual(expected)
})

it('does not publish an approval after its owner retires during the grant', async () => {
  const store = createMdxConsentStore(file)
  const saved: (typeof scope)[] = []
  store.onSavedApproval((approval) => saved.push(approval))
  const lifetime = new AbortController()
  const approval = store.grant(scope, () => !lifetime.signal.aborted)
  await Promise.resolve()
  lifetime.abort()
  await expect(approval).rejects.toThrow()
  expect(saved).toEqual([])
  expect(await store.allows(scope)).toBe(false)
  expect(await createMdxConsentStore(file).allows(scope)).toBe(false)
})

it('keeps unrelated concurrent grants without letting an older approval undo revocation', async () => {
  const store = createMdxConsentStore(file)
  const unrelated = { ...scope, origin: 'https://cdn.example' }
  const kept = { ...scope, origin: 'https://assets.example' }
  await store.grant(scope)
  await store.grant(kept)

  const approval = store.grant(scope)
  const checking = store.allows(scope)
  await Promise.resolve()
  await Promise.all([
    expect(approval).rejects.toThrow(),
    expect(checking).resolves.toBe(false),
    store.grant(unrelated),
    store.revoke(scope),
  ])

  const reopened = createMdxConsentStore(file)
  expect(await reopened.allows(scope)).toBe(false)
  expect(await reopened.allows(unrelated)).toBe(true)
  expect(await reopened.allows(kept)).toBe(true)
})
