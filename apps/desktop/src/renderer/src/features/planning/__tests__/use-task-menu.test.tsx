import { Provider, createStore } from 'jotai'
import { describe, expect, it } from 'vitest'
import type { Task } from '@holi/shared'
import type { MenuAction } from '@/composites/menu-actions'
import { installFakeHoli, type FakeHoli } from '@/test/fake-holi'
import { render, act } from '@/test/render'
import { activeRemoteAtom } from '@/state/vaults'
import { useTaskMenu } from '@/features/planning/use-task-menu'

describe('useTaskMenu', () => {
  it('shows and removes an existing assignee regardless of login casing', async () => {
    let holi: FakeHoli | null = installFakeHoli()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/notes')
    const task: Task = {
      path: 'projects/task.write-tests.md',
      title: 'Write tests',
      description: '',
      status: 'todo',
      tags: [],
      assignees: ['Ada'],
    }
    let actions: ((task: Task) => MenuAction[]) | null = null

    function MenuHarness() {
      const menu = useTaskMenu({
        statuses: [{ id: 'todo', name: 'To do', category: 'unstarted' }],
        people: ['ada'],
        today: '2026-01-01',
        onOpenTask: () => {},
        onMove: () => {},
      })
      actions = menu.actions
      return menu.dialogs
    }

    try {
      render(
        <Provider store={store}>
          <MenuHarness />
        </Provider>,
      )
      let assignee: Extract<MenuAction, { kind: 'sub' }> | undefined
      await act(async () => {
        assignee = actions?.(task).find(
          (action): action is Extract<MenuAction, { kind: 'sub' }> =>
            action.kind === 'sub' && action.label === 'Assign',
        )
      })
      const ada = assignee?.items.find(
        (action): action is Extract<MenuAction, { kind: 'check' }> =>
          action.kind === 'check' && action.label === 'ada',
      )
      expect(ada?.checked).toBe(true)

      await act(async () => ada?.toggle())

      const update = holi!.calls.find((call) => call.path === 'cap.run')
      expect(update?.input).toMatchObject({ remote: 'syv-ai/notes', name: 'tasks.update' })
      expect(JSON.parse((update!.input as { paramsJson: string }).paramsJson)).toMatchObject({
        path: task.path,
        patch: { assignees: [] },
      })
    } finally {
      holi?.restore()
      holi = null
    }
  })
})
