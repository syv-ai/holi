import { afterEach, expect, test, vi } from 'vitest'
import { createStore } from 'jotai'
import { registerBuffer } from '@/lib/buffer-registry'
import { saveEntryClose, closesSplit, type EntryCloseIntent } from '../shell-close'
import { shellWorkspaceAtom } from '../shell-tabs'
import {
  allTabs,
  emptyWorkspace,
  openInSplit,
  openNewTab,
  openTab,
  setSticky,
} from '../shell-workspace'
import { activeRemoteAtom } from '../vaults'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

function splitIntent() {
  const store = createStore()
  const remote = 'demo/first'
  const workspace = openInSplit(openTab(emptyWorkspace(), 'Plan.md'), 'Ideas.md')
  store.set(activeRemoteAtom, remote)
  store.set(shellWorkspaceAtom, workspace)
  const trackedWorkspace = store.get(shellWorkspaceAtom)
  const intent: EntryCloseIntent = {
    remote,
    workspace: trackedWorkspace,
    request: { kind: 'entry', id: workspace.active! },
  }
  return { store, intent }
}

function pendingBuffer() {
  let finish!: () => void
  const flush = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
  const freeze = vi.fn()
  cleanups.push(registerBuffer(flush, flush, freeze))
  return { flush, freeze, finish: () => finish() }
}

test('confirmed closure waits for buffers to save and keeps the split in closed history', async () => {
  const { store, intent } = splitIntent()
  const buffer = pendingBuffer()
  const closing = saveEntryClose(store, intent)
  expect(buffer.flush).toHaveBeenCalledOnce()
  expect(buffer.freeze).toHaveBeenLastCalledWith(true)
  expect(store.get(shellWorkspaceAtom)).toBe(intent.workspace)
  buffer.finish()
  await closing
  expect(store.get(shellWorkspaceAtom).entries).toEqual([])
  expect(store.get(shellWorkspaceAtom).closed).toEqual([
    { views: ['Plan.md', 'Ideas.md'], shares: [0.5, 0.5] },
  ])
  expect(buffer.freeze).toHaveBeenLastCalledWith(false)
})

test('closing one split member saves only that removed document', async () => {
  const { store, intent } = splitIntent()
  const unrelatedFailure = vi.fn(async () => {
    throw new Error('unrelated document failed')
  })
  cleanups.push(
    registerBuffer(unrelatedFailure, undefined, undefined, {
      remote: intent.remote!,
      path: 'Plan.md',
    }),
  )
  const request = { kind: 'member', id: 'Ideas.md' } as const
  await expect(saveEntryClose(store, { ...intent, request })).resolves.toBeUndefined()
  expect(unrelatedFailure).not.toHaveBeenCalled()
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['Plan.md'])
})

test('a failed Mail draft save does not block closing an unrelated tab', async () => {
  const { store, intent } = splitIntent()
  const mailSave = vi.fn(async () => {
    throw new Error('not found in Google')
  })
  cleanups.push(
    registerBuffer(mailSave, mailSave, undefined, {
      remote: intent.remote!,
      path: 'Mail draft d-1',
      tab: 'holi:app:mail',
    }),
  )
  const request = { kind: 'member', id: 'Ideas.md' } as const
  await expect(saveEntryClose(store, { ...intent, request })).resolves.toBeUndefined()
  expect(mailSave).not.toHaveBeenCalled()
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['Plan.md'])
})

test('closing Mail fails closed and leaves its dirty draft buffer registered', async () => {
  const { store, intent } = splitIntent()
  const mailSave = vi.fn(async () => {
    throw new Error('not found in Google')
  })
  cleanups.push(
    registerBuffer(mailSave, mailSave, undefined, {
      remote: intent.remote!,
      path: 'Mail draft d-1',
      tab: 'holi:app:mail',
    }),
  )
  const mailWorkspace = openTab(openTab(emptyWorkspace(), 'Plan.md'), 'holi:app:mail')
  store.set(shellWorkspaceAtom, mailWorkspace)
  expect(allTabs(mailWorkspace)).toContain('holi:app:mail')
  const mailIntent = {
    ...intent,
    workspace: store.get(shellWorkspaceAtom),
    request: { kind: 'member', id: 'holi:app:mail' } as const,
  }
  await expect(saveEntryClose(store, mailIntent)).rejects.toMatchObject({
    message: expect.stringContaining('Mail draft d-1'),
    cause: expect.objectContaining({ message: 'not found in Google' }),
  })
  expect(allTabs(store.get(shellWorkspaceAtom))).toContain('holi:app:mail')
  expect(mailSave).toHaveBeenCalledOnce()
  await expect(saveEntryClose(store, mailIntent)).rejects.toThrow('not found in Google')
  expect(mailSave).toHaveBeenCalledTimes(2)
})

test('a failed save leaves the approved workspace intact and unfreezes its buffers', async () => {
  const { store, intent } = splitIntent()
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const flush = vi
    .fn()
    .mockRejectedValueOnce(new Error('disk is full'))
    .mockResolvedValueOnce(undefined)
  const freeze = vi.fn()
  cleanups.push(registerBuffer(flush, flush, freeze))
  await expect(saveEntryClose(store, intent)).rejects.toThrow('disk is full')
  expect(store.get(shellWorkspaceAtom)).toBe(intent.workspace)
  expect(error).toHaveBeenCalled()
  expect(freeze).toHaveBeenLastCalledWith(false)

  await saveEntryClose(store, intent)
  expect(store.get(shellWorkspaceAtom).entries).toEqual([])
  expect(flush).toHaveBeenCalledTimes(2)
  expect(freeze).toHaveBeenLastCalledWith(false)
})

test('a workspace changed while saving cannot be closed by an earlier confirmation', async () => {
  const { store, intent } = splitIntent()
  const buffer = pendingBuffer()
  const closing = saveEntryClose(store, intent)
  store.set(shellWorkspaceAtom, openNewTab(intent.workspace))
  const changed = store.get(shellWorkspaceAtom)
  buffer.finish()
  await closing
  expect(store.get(shellWorkspaceAtom)).toBe(changed)
})

test('switching vaults while saving closes neither vault workspace', async () => {
  const { store, intent } = splitIntent()
  const buffer = pendingBuffer()
  const closing = saveEntryClose(store, intent)
  store.set(activeRemoteAtom, 'demo/second')
  store.set(shellWorkspaceAtom, openTab(emptyWorkspace(), 'Other.md'))
  const second = store.get(shellWorkspaceAtom)
  buffer.finish()
  await closing
  expect(store.get(shellWorkspaceAtom)).toBe(second)
  store.set(activeRemoteAtom, intent.remote)
  expect(store.get(shellWorkspaceAtom)).toBe(intent.workspace)
})

test('an already stale confirmation does not start saving or change the workspace', async () => {
  const { store, intent } = splitIntent()
  const flush = vi.fn(async () => {})
  cleanups.push(registerBuffer(flush))
  store.set(shellWorkspaceAtom, openNewTab(intent.workspace))
  const changed = store.get(shellWorkspaceAtom)
  await saveEntryClose(store, intent)
  expect(flush).not.toHaveBeenCalled()
  expect(store.get(shellWorkspaceAtom)).toBe(changed)
})

test('ordinary and bulk closes preserve a sticky split without asking to close it; explicit close saves and removes it', async () => {
  const { store, intent } = splitIntent()
  store.set(shellWorkspaceAtom, setSticky(intent.workspace, 'Plan.md', true))
  const workspace = store.get(shellWorkspaceAtom)
  for (const request of [{ kind: 'entry', id: workspace.active! }, { kind: 'all' }] as const) {
    expect(closesSplit(workspace, request)).toBe(false)
    await saveEntryClose(store, { ...intent, workspace, request })
    expect(store.get(shellWorkspaceAtom)).toBe(workspace)
  }
  const request = { kind: 'entry', id: workspace.active!, explicit: true } as const
  expect(closesSplit(workspace, request)).toBe(true)
  await saveEntryClose(store, { ...intent, workspace, request })
  expect(store.get(shellWorkspaceAtom).entries).toEqual([])
  expect(store.get(shellWorkspaceAtom).sticky).toEqual([])
})
