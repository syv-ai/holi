import { createElement } from 'react'
import { EditorView } from '@codemirror/view'
import { createStore, Provider } from 'jotai'
import { afterEach, describe, expect, it } from 'vitest'
import { emptyVaultSnapshot, type VaultSnapshot } from '@holi/shared'
import { FileView } from '@/features/files/file-view'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'
import { act, render, waitFor } from '@/test/render'
import {
  activeRemoteAtom,
  openedRemoteAtom,
  renameNoteAtom,
  moveNotesAtom,
  deleteManyAtom,
  snapshotAtom,
} from '@/state/vaults'
import { moveTaskAtom } from '@/state/tasks'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { allTabs } from '@/state/shell-workspace'
import { pendingShareAtom } from '@/state/share-confirm'

Range.prototype.getBoundingClientRect ??= () => new DOMRect()
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList

let holi: FakeHoli | null = null
afterEach(() => {
  holi?.restore()
  holi = null
})

const emptySnapshot = (): VaultSnapshot => emptyVaultSnapshot()

describe('renameNoteAtom', () => {
  it('flushes the open editor, commits, renames, commits — and retargets the open tab', async () => {
    holi = installFakeHoli((op) => {
      if (op.path === 'notes.read') return 'a\n'
      if (op.path === 'history.list' || op.path === 'github.fileContributors') return []
      if (op.path === 'notes.rename') return { rewritten: [] }
      if (op.path === 'vaults.snapshot') return emptySnapshot()
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/notes')
    store.set(openTabAtom, { kind: 'doc', path: 'old.txt' })
    const at = (path: string) =>
      createElement(Provider, { store }, createElement(FileView, { path }))
    const view = render(at('old.txt'))

    const content = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.cm-content')
      if (node === null) throw new Error('no editor yet')
      return node
    })
    const editor = EditorView.findFromDOM(content)!
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: 'b\n' } })

    await act(() => store.set(renameNoteAtom, { from: 'old.txt', to: 'sub/new.txt' }))
    view.rerender(at('sub/new.txt'))
    await act(() => new Promise((resolve) => setTimeout(resolve, 800)))
    view.unmount()

    const ops = holi.calls
      .filter((c) => !['notes.read', 'history.list', 'github.fileContributors'].includes(c.path))
      .map((c) => c.path)
    expect(ops).toEqual([
      'notes.write',
      'sync.commitNow',
      'notes.rename',
      'vaults.snapshot',
      'sync.commitNow',
    ])
    expect(holi.calls.find((c) => c.path === 'notes.write')!.input).toEqual({
      remote: 'syv-ai/notes',
      path: 'old.txt',
      text: 'b\n',
      editor: true,
    })
    expect(allTabs(store.get(shellWorkspaceAtom))).toEqual(['sub/new.txt'])
  })

  it.each(['rename', 'move', 'delete'] as const)(
    'blocks edits during %s without a ghost write',
    async (operation) => {
      let releaseCommit!: () => void
      let releaseMutation!: () => void
      let committing = false
      let mutating = false
      let commits = 0
      const commit = new Promise<void>((resolve) => {
        releaseCommit = resolve
      })
      const mutation = new Promise<void>((resolve) => {
        releaseMutation = resolve
      })
      holi = installFakeHoli((op) => {
        if (op.path === 'notes.read') return 'a\n'
        if (op.path === 'history.list' || op.path === 'github.fileContributors') return []
        if (op.path === 'sync.commitNow' && ++commits === 1) {
          committing = true
          return commit
        }
        if (['notes.rename', 'notes.move', 'notes.deleteMany'].includes(op.path)) {
          mutating = true
          return mutation
        }
        if (op.path === 'vaults.snapshot') return emptySnapshot()
        return undefined
      })
      const store = createStore()
      store.set(activeRemoteAtom, 'syv-ai/notes')
      store.set(openedRemoteAtom, 'syv-ai/notes')
      const view = render(
        createElement(Provider, { store }, createElement(FileView, { path: 'old.txt' })),
      )
      const editor = await waitFor(() => {
        const node = document.querySelector<HTMLElement>('.cm-content')
        if (node === null) throw new Error('editor not ready')
        return EditorView.findFromDOM(node)!
      })
      const action =
        operation === 'rename'
          ? () => store.set(renameNoteAtom, { from: 'old.txt', to: 'new.txt' })
          : operation === 'move'
            ? () => store.set(moveNotesAtom, { moves: [{ from: 'old.txt', to: 'new.txt' }] })
            : () => store.set(deleteManyAtom, { paths: ['old.txt'] })
      const pending = action()
      try {
        await waitFor(() => expect(committing).toBe(true))
        act(() =>
          editor.dispatch({
            changes: { from: 0, to: editor.state.doc.length, insert: 'during commit\n' },
          }),
        )
        releaseCommit()
        await waitFor(() => expect(mutating).toBe(true))
        expect(editor.contentDOM).toHaveAttribute('contenteditable', 'false')
        act(() => editor.dispatch({ changes: { from: 0, insert: 'ghost' } }))
        expect(editor.state.doc.toString()).toBe('during commit\n')
        releaseMutation()
        await act(async () => void (await pending))
        view.unmount()
        await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
        const writes = holi.calls.filter((op) => op.path === 'notes.write')
        expect(writes.map((op) => op.input)).toEqual([
          { remote: 'syv-ai/notes', path: 'old.txt', text: 'during commit\n', editor: true },
        ])
      } finally {
        releaseCommit()
        releaseMutation()
        await pending
        view.unmount()
      }
    },
  )

  it('is a no-op with no vault open', async () => {
    holi = installFakeHoli()
    const store = createStore()

    await store.set(renameNoteAtom, { from: 'a.md', to: 'b.md' })

    expect(holi.calls).toEqual([])
  })
})

describe('a rename or move that would share a local file', () => {
  const REMOTE = 'syv-ai/notes'
  const share = { from: 'Untitled.local.md', to: 'Plan.md' }

  function vault() {
    holi = installFakeHoli((op) => {
      if (op.path === 'notes.move' || op.path === 'notes.rename') return { rewritten: [] }
      if (op.path === 'vaults.snapshot') return emptySnapshot()
      if (op.path === 'cap.run') return { path: 'q/task.x.md' }
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, REMOTE)
    store.set(openedRemoteAtom, REMOTE)
    return store
  }

  const asked = (store: ReturnType<typeof createStore>) =>
    waitFor(() => {
      const pending = store.get(pendingShareAtom)
      if (pending === null) throw new Error('not asked yet')
      return pending
    })

  it.each([
    [
      'move',
      (store: ReturnType<typeof createStore>) => store.set(moveNotesAtom, { moves: [share] }),
    ],
    ['rename', (store: ReturnType<typeof createStore>) => store.set(renameNoteAtom, share)],
  ] as const)('asks first, and a %s that is declined touches nothing', async (_name, run) => {
    const store = vault()

    const declined = run(store)
    const pending = await asked(store)
    expect(pending.paths).toEqual([share.from])
    expect(holi!.calls).toEqual([])
    pending.answer(false)

    expect(await declined).toBe('declined')
    expect(holi!.calls).toEqual([])
    expect(store.get(pendingShareAtom)).toBeNull()
  })

  it('moves once confirmed, telling main the share was confirmed', async () => {
    const store = vault()

    const shared = store.set(moveNotesAtom, { moves: [share] })
    ;(await asked(store)).answer(true)
    await shared

    expect(holi!.calls.find((call) => call.path === 'notes.move')!.input).toEqual({
      remote: REMOTE,
      moves: [share],
      folders: [],
      share: true,
    })
  })

  it('asks about a folder that would be shared, though no file of it was listed', async () => {
    const store = vault()
    const folders = [{ from: 'drafts.local.d', to: 'drafts' }]

    const declined = store.set(moveNotesAtom, { moves: [], folders })
    const pending = await asked(store)
    expect(pending.paths).toEqual(['drafts.local.d'])
    pending.answer(false)

    expect(await declined).toBe('declined')
    expect(holi!.calls).toEqual([])
  })

  it('asks before a task leaves a local folder, and tells main once confirmed', async () => {
    const store = vault()

    const declined = store.set(moveTaskAtom, 'p.local.d/task.x.md', 'q')
    const first = await asked(store)
    expect(first.paths).toEqual(['p.local.d/task.x.md'])
    expect(first.remote).toBe(REMOTE)
    first.answer(false)
    expect(await declined).toBeNull()
    expect(holi!.calls).toEqual([])

    const moved = store.set(moveTaskAtom, 'p.local.d/task.x.md', 'q')
    ;(await asked(store)).answer(true)
    await moved
    const run = holi!.calls.find((call) => call.path === 'cap.run')!.input as {
      paramsJson: string
    }
    expect(JSON.parse(run.paramsJson)).toEqual({
      path: 'p.local.d/task.x.md',
      folder: 'q',
      share: true,
    })
  })

  it('does not ask when the name is taken, and leaves the clash to main', async () => {
    const store = vault()
    store.set(snapshotAtom, {
      ...emptySnapshot(),
      docs: [{ path: 'Plan.md', title: 'Plan', updatedAt: '2026-10-23T10:00:00Z' }],
    } as never)

    await store.set(renameNoteAtom, share)

    expect(store.get(pendingShareAtom)).toBeNull()
    expect(holi!.calls.find((call) => call.path === 'notes.rename')!.input).toEqual({
      remote: REMOTE,
      ...share,
    })
  })

  it('does not ask about a move that keeps a file local', async () => {
    const store = vault()

    await store.set(moveNotesAtom, {
      moves: [{ from: 'Untitled.local.md', to: 'inbox/Plan.local.md' }],
    })

    expect(store.get(pendingShareAtom)).toBeNull()
    expect(holi!.calls.map((call) => call.path)).toContain('notes.move')
  })
})
