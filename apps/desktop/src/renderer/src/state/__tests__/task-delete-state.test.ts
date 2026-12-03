import { afterEach, describe, expect, it } from 'vitest'
import { createStore } from 'jotai'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'
import { registerBuffer } from '@/lib/buffer-registry'
import { allTabs } from '@/state/shell-workspace'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { activeRemoteAtom, openedRemoteAtom } from '@/state/vaults'
import { deleteTasksAtom } from '@/state/tasks'

let holi: FakeHoli | null = null
let unregisterBuffer: (() => void) | null = null
afterEach(() => {
  unregisterBuffer?.()
  unregisterBuffer = null
  holi?.restore()
  holi = null
})

const emptySnapshot = () => ({ docs: [], claimed: {}, files: [], dirs: [], icons: {}, ignored: [] })

describe('deleteTasksAtom', () => {
  it('saves an open edited task before deletion and keeps its tab when deletion fails', async () => {
    let frozen = false
    let savedText = ''
    holi = installFakeHoli((op) => {
      if (op.path === 'cap.run' && (op.input as { name?: string })?.name === 'tasks.delete') {
        expect(frozen).toBe(true)
        throw new Error('delete failed')
      }
      if (op.path === 'vaults.snapshot') return emptySnapshot()
      return undefined
    })
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/notes')
    store.set(openedRemoteAtom, 'syv-ai/notes')
    store.set(openTabAtom, { kind: 'doc', path: 'projects/task.write-tests.md' })
    unregisterBuffer = registerBuffer(
      async () => {
        savedText = 'edited task body'
      },
      undefined,
      (value) => {
        frozen = value
      },
    )

    await expect(store.set(deleteTasksAtom, ['projects/task.write-tests.md'])).rejects.toThrow(
      'delete failed',
    )

    expect(savedText).toBe('edited task body')
    expect(holi.calls).toContainEqual({
      path: 'cap.run',
      input: {
        remote: 'syv-ai/notes',
        name: 'tasks.delete',
        paramsJson: JSON.stringify({ path: 'projects/task.write-tests.md' }),
      },
    })
    expect(allTabs(store.get(shellWorkspaceAtom))).toContain('projects/task.write-tests.md')
    expect(frozen).toBe(false)
  })

  it('closes a task tab after successful deletion', async () => {
    holi = installFakeHoli((op) => (op.path === 'vaults.snapshot' ? emptySnapshot() : undefined))
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/notes')
    store.set(openedRemoteAtom, 'syv-ai/notes')
    store.set(openTabAtom, { kind: 'doc', path: 'projects/task.done.md' })

    await store.set(deleteTasksAtom, ['projects/task.done.md'])

    expect(allTabs(store.get(shellWorkspaceAtom))).not.toContain('projects/task.done.md')
    expect(holi.calls).toContainEqual({
      path: 'cap.run',
      input: {
        remote: 'syv-ai/notes',
        name: 'tasks.delete',
        paramsJson: JSON.stringify({ path: 'projects/task.done.md' }),
      },
    })
  })
})
