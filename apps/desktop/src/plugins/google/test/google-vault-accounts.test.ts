import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVaultAccounts } from '../main/vault-accounts'

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-vault-accounts-'))
  dirs.push(dir)
  return join(dir, 'google-vault-accounts.json')
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const VAULT = 'nthomsencph/privat'
const WORK = 'syv/krifa'
const SUB = '104729384756102938475'
const OTHER_SUB = '118273645500011122233'

describe('createVaultAccounts', () => {
  it('reads as empty before anything is written', async () => {
    const store = createVaultAccounts(await tempFile())
    expect(await store.subFor(VAULT)).toBeNull()
    expect(await store.all()).toEqual({})
  })

  it('remembers which account a vault uses', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    expect(await store.subFor(VAULT)).toBe(SUB)
  })

  it('adds without changing the selected vault choice', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    expect(await store.subFor(VAULT)).toBe(SUB)
    expect(await store.all()).toEqual({ [VAULT]: { accounts: [SUB, OTHER_SUB], defaultSub: SUB } })
  })

  it('adds connections, selects a default, persists selection, and removes only one member', async () => {
    const path = await tempFile()
    const store = createVaultAccounts(path)
    await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    expect(await store.all()).toEqual({ [VAULT]: { accounts: [SUB, OTHER_SUB], defaultSub: SUB } })
    const oldA = await store.bindingFor(VAULT, SUB)
    await store.select(VAULT, OTHER_SUB)
    expect(store.isCurrentBinding(VAULT, oldA)).toBe(true)
    const reopened = createVaultAccounts(path)
    expect(await reopened.subFor(VAULT)).toBe(OTHER_SUB)
    const reopenedA = await reopened.bindingFor(VAULT, SUB)
    await reopened.unlinkConnection(VAULT, SUB)
    expect(await reopened.all()).toEqual({
      [VAULT]: { accounts: [OTHER_SUB], defaultSub: OTHER_SUB },
    })
    expect(reopened.isCurrentBinding(VAULT, reopenedA)).toBe(false)
    await reopened.link(VAULT, SUB)
    const readded = await reopened.bindingFor(VAULT, SUB)
    expect(reopened.isCurrentBinding(VAULT, reopenedA)).toBe(false)
    expect(readded.sub).toBe(SUB)
  })

  it('replaces only an owned legacy member in one durable migration', async () => {
    const path = await tempFile()
    const store = createVaultAccounts(path)
    await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    const oldBinding = await store.bindingFor(VAULT, SUB)
    const otherBinding = await store.bindingFor(VAULT, OTHER_SUB)

    await store.migrateLegacy(VAULT, SUB, 'opaque-connection')

    expect(await store.all()).toEqual({
      [VAULT]: { accounts: ['opaque-connection', OTHER_SUB], defaultSub: 'opaque-connection' },
    })
    expect(store.isCurrentBinding(VAULT, oldBinding)).toBe(false)
    expect(store.isCurrentBinding(VAULT, otherBinding)).toBe(true)
    const reopened = createVaultAccounts(path)
    expect(await reopened.all()).toEqual(await store.all())
    await expect(reopened.migrateLegacy(VAULT, 'unowned-id', 'another-id')).rejects.toThrow()
  })

  it('keeps the old mapping on disk when migration publication fails', async () => {
    const path = await tempFile()
    const store = createVaultAccounts(path)
    await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    await mkdir(`${path}.tmp`)

    await expect(store.migrateLegacy(VAULT, SUB, 'opaque-connection')).rejects.toThrow()

    expect(await createVaultAccounts(path).all()).toEqual({
      [VAULT]: { accounts: [SUB, OTHER_SUB], defaultSub: SUB },
    })
  })

  it('tracks default and explicit bindings independently', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    const defaultBinding = await store.bindingFor(VAULT)
    const explicitBinding = await store.bindingFor(VAULT, SUB)
    await store.select(VAULT, OTHER_SUB)
    expect(store.isCurrentBinding(VAULT, defaultBinding)).toBe(false)
    expect(store.isCurrentBinding(VAULT, explicitBinding)).toBe(true)
    await store.unlinkConnection(VAULT, SUB)
    expect(store.isCurrentBinding(VAULT, explicitBinding)).toBe(false)
    await store.link(VAULT, SUB)
    expect(store.isCurrentBinding(VAULT, explicitBinding)).toBe(false)
  })

  it('undoes a link without removing other members or promoting one implicitly', async () => {
    const store = createVaultAccounts(await tempFile())
    const undoA = await store.link(VAULT, SUB)
    await store.link(VAULT, OTHER_SUB)
    await Promise.race([
      undoA(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('rollback stalled')), 500)),
    ])
    expect(await store.all()).toEqual({
      [VAULT]: { accounts: [OTHER_SUB], defaultSub: null },
    })
  })

  it('restores only the reconnected member expiration when undoing after restart', async () => {
    const path = await tempFile()
    const store = createVaultAccounts(path)
    const expiredA = 'account-a'
    const healthyB = 'account-b'
    const expiredC = 'account-c'
    await store.link(VAULT, expiredA)
    await store.link(VAULT, healthyB)
    await store.link(VAULT, expiredC)
    await store.expireAccount(expiredA)

    const undoReconnect = await store.link(VAULT, expiredA)
    await store.expireAccount(expiredC)
    await undoReconnect()

    const reopened = createVaultAccounts(path)
    expect(await reopened.all()).toEqual({
      [VAULT]: { accounts: [healthyB], defaultSub: null },
    })
    expect(await reopened.needsReconnect(VAULT)).toBe(true)

    await reopened.link(VAULT, expiredA)
    const afterCheckingA = createVaultAccounts(path)
    expect(await afterCheckingA.needsReconnect(VAULT)).toBe(true)
    await afterCheckingA.link(VAULT, expiredC)
    const afterCheckingC = createVaultAccounts(path)
    expect(await afterCheckingC.needsReconnect(VAULT)).toBe(false)
  })

  it('does not undo a member that existed before link', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    const undo = await store.link(VAULT, SUB)
    await undo()
    expect(await store.subFor(VAULT)).toBe(SUB)
  })

  it('migrates a legacy account string as the sole default connection', async () => {
    const path = await tempFile()
    await writeFile(path, JSON.stringify({ [VAULT]: SUB }), 'utf8')
    const store = createVaultAccounts(path)
    expect(await store.all()).toEqual({ [VAULT]: { accounts: [SUB], defaultSub: SUB } })
  })

  it('lets two vaults share one account', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    await store.link(WORK, SUB)
    expect(await store.all()).toEqual({
      [VAULT]: { accounts: [SUB], defaultSub: SUB },
      [WORK]: { accounts: [SUB], defaultSub: SUB },
    })
  })

  it('unlinks one vault and leaves the other alone', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    await store.link(WORK, SUB)

    await store.unlinkVault(VAULT)

    expect(await store.subFor(VAULT)).toBeNull()
    expect(await store.subFor(WORK)).toBe(SUB)
  })

  it('unlinks every vault pointing at a removed account, and only those', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.link(VAULT, SUB)
    await store.link(WORK, SUB)
    await store.link('a/third', OTHER_SUB)

    await store.unlinkAccount(SUB)

    expect(await store.all()).toEqual({
      'a/third': { accounts: [OTHER_SUB], defaultSub: OTHER_SUB },
    })
  })

  it('unlinking a vault that was never linked is a no-op, not an error', async () => {
    const store = createVaultAccounts(await tempFile())
    await store.unlinkVault(VAULT)
    expect(await store.all()).toEqual({})
  })

  it('links no account from a damaged file, and keeps that file when one is linked', async () => {
    const path = await tempFile()
    const damaged = JSON.stringify({
      [WORK]: { accounts: [OTHER_SUB], defaultSub: OTHER_SUB },
    }).slice(0, -1)
    await writeFile(path, damaged, 'utf8')
    const store = createVaultAccounts(path)
    expect(await store.subFor(WORK)).toBeNull()

    await store.link(VAULT, SUB)

    expect(await store.all()).toEqual({ [VAULT]: { accounts: [SUB], defaultSub: SUB } })
    const [aside] = (await readdir(join(path, '..'))).filter(
      (name) => name !== 'google-vault-accounts.json',
    )
    expect(await readFile(join(path, '..', aside!), 'utf8')).toBe(damaged)
  })

  it('drops an entry that is not a string and keeps its siblings', async () => {
    const path = await tempFile()
    await writeFile(path, JSON.stringify({ [VAULT]: SUB, [WORK]: 42 }), 'utf8')
    const store = createVaultAccounts(path)
    expect(await store.all()).toEqual({ [VAULT]: { accounts: [SUB], defaultSub: SUB } })
  })

  it('leaves no temporary file behind', async () => {
    const path = await tempFile()
    const store = createVaultAccounts(path)
    await store.link(VAULT, SUB)
    const entries = await readdir(join(path, '..'))
    expect(entries).toEqual(['google-vault-accounts.json'])
  })
})
