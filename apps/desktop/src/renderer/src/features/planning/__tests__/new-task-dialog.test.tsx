/**
 * New task is private unless Sharing says otherwise, as every new task is
 * (docs/features/tasks.md), and the choice rides along with the create.
 */
import { DEFAULT_STATUSES, emptyVaultSnapshot } from '@holi/shared'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { createStore, Provider } from 'jotai'
import { expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@/test/render'
import { snapshotAtom } from '@/state/vaults'
import { vimCodeEditingAtom } from '@/state/preferences'
import { NewTaskDialog } from '../new-task-dialog'

// ProseMirror measures the caret; jsdom has no layout.
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
Range.prototype.getClientRects ??= () =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  }) as unknown as DOMRectList
Element.prototype.scrollIntoView ??= () => undefined
document.elementFromPoint ??= () => null

function setup() {
  const store = createStore()
  store.set(snapshotAtom, emptyVaultSnapshot())
  const onCreate = vi.fn(() => Promise.resolve())
  render(
    <Provider store={store}>
      <NewTaskDialog
        open
        onOpenChange={() => {}}
        statuses={DEFAULT_STATUSES}
        defaultStatus="todo"
        today="2026-10-25"
        onCreate={onCreate}
      />
    </Provider>,
  )
  return { onCreate }
}

test('a new task is private until it is shared', async () => {
  const { onCreate } = setup()
  await userEvent.type(screen.getByPlaceholderText('Task title'), 'Write the brief')
  expect(screen.getByRole('button', { name: 'Sharing: Private' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Create task' }))
  await waitFor(() =>
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write the brief', shared: false }),
    ),
  )
})

test('task creation preserves description headings after adding the task title', async () => {
  const { onCreate } = setup()
  await userEvent.type(screen.getByPlaceholderText('Task title'), 'Ship release')
  await userEvent.click(screen.getByRole('textbox', { name: 'Description' }))
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Description' }),
    '## Acceptance criteria{Enter}Ready to ship',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Create task' }))

  await waitFor(() =>
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Ship release',
        description: expect.stringContaining('## Acceptance criteria'),
      }),
    ),
  )
})

test('Vim Escape leaves the description in normal mode without dismissing the dialog', async () => {
  const store = createStore()
  store.set(snapshotAtom, emptyVaultSnapshot())
  store.set(vimCodeEditingAtom, true)
  render(
    <Provider store={store}>
      <NewTaskDialog
        open
        onOpenChange={() => {}}
        statuses={DEFAULT_STATUSES}
        defaultStatus="todo"
        today="2026-10-25"
        onCreate={vi.fn(() => Promise.resolve())}
      />
    </Provider>,
  )
  fireEvent.change(screen.getByPlaceholderText('Task title'), {
    target: { value: 'Keep the draft' },
  })
  expect(screen.getByPlaceholderText('Task title')).toHaveValue('Keep the draft')
  const description = screen.getByRole('textbox', { name: 'Description' })
  await userEvent.click(description)
  await userEvent.keyboard('i')
  await userEvent.type(description, 'Description text', { skipClick: true })
  expect(description).toHaveFocus()
  expect(description).toHaveAttribute('data-vim-mode', 'insert')
  expect(description).toHaveTextContent('Description text')
  expect(screen.getByPlaceholderText('Task title')).toHaveValue('Keep the draft')
  await userEvent.keyboard('{Escape}')

  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByPlaceholderText('Task title')).toHaveValue('Keep the draft')
  expect(description).toHaveTextContent('Description text')
  expect(description).toHaveAttribute('data-vim-mode', 'normal')
})

test('Shared with vault makes a committed task', async () => {
  const { onCreate } = setup()
  await userEvent.type(screen.getByPlaceholderText('Task title'), 'Write the brief')
  await userEvent.click(screen.getByRole('button', { name: 'Sharing: Private' }))
  await userEvent.click(await screen.findByRole('menuitemradio', { name: /Shared with vault/ }))
  await userEvent.click(screen.getByRole('button', { name: 'Create task' }))
  await waitFor(() =>
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ shared: true })),
  )
})

test('an unedited open draft follows the asynchronously loaded default status', async () => {
  const store = createStore()
  store.set(snapshotAtom, emptyVaultSnapshot())
  const { rerender } = render(
    <Provider store={store}>
      <NewTaskDialog
        open
        onOpenChange={() => {}}
        statuses={DEFAULT_STATUSES}
        defaultStatus="todo"
        today="2026-10-25"
        onCreate={vi.fn(() => Promise.resolve())}
      />
    </Provider>,
  )

  expect(screen.getByRole('button', { name: 'Status: To do' })).toBeInTheDocument()
  // The project/status snapshot can arrive after this always-mounted dialog.
  // An untouched draft adopts its new default.
  rerender(
    <Provider store={store}>
      <NewTaskDialog
        open
        onOpenChange={() => {}}
        statuses={DEFAULT_STATUSES}
        defaultStatus="doing"
        today="2026-10-25"
        onCreate={vi.fn(() => Promise.resolve())}
      />
    </Provider>,
  )
  expect(screen.getByRole('button', { name: 'Status: In progress' })).toBeInTheDocument()
})

test('Cancel survives focus changing during pointer down', async () => {
  const store = createStore()
  store.set(snapshotAtom, emptyVaultSnapshot())
  const onOpenChange = vi.fn()
  function Harness() {
    const [focused, setFocused] = useState(false)
    return (
      <div onPointerDown={() => setFocused(true)}>
        <NewTaskDialog
          open
          focused={focused}
          onOpenChange={onOpenChange}
          statuses={DEFAULT_STATUSES}
          defaultStatus="todo"
          today="2026-10-25"
          onCreate={vi.fn(() => Promise.resolve())}
        />
      </div>
    )
  }
  render(
    <Provider store={store}>
      <Harness />
    </Provider>,
  )

  await userEvent.type(screen.getByPlaceholderText('Task title'), 'Keep this draft')
  const cancel = screen.getByRole('button', { name: 'Cancel' })
  fireEvent.pointerDown(cancel)
  expect(document.body.style.pointerEvents).not.toBe('none')
  await userEvent.click(cancel)
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

test('Cancel resets on reopen while temporarily hiding preserves the live draft', async () => {
  const store = createStore()
  store.set(snapshotAtom, emptyVaultSnapshot())
  const props = {
    onOpenChange: vi.fn(),
    statuses: DEFAULT_STATUSES,
    defaultStatus: 'todo',
    today: '2026-10-25',
    onCreate: vi.fn(() => Promise.resolve()),
  }
  const view = render(
    <Provider store={store}>
      <NewTaskDialog open {...props} />
    </Provider>,
  )

  await userEvent.type(screen.getByPlaceholderText('Task title'), 'Keep this draft')
  view.rerender(
    <Provider store={store}>
      <NewTaskDialog open visible={false} {...props} />
    </Provider>,
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  view.rerender(
    <Provider store={store}>
      <NewTaskDialog open {...props} />
    </Provider>,
  )
  expect(screen.getByPlaceholderText('Task title')).toHaveValue('Keep this draft')

  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  view.rerender(
    <Provider store={store}>
      <NewTaskDialog open={false} {...props} />
    </Provider>,
  )
  view.rerender(
    <Provider store={store}>
      <NewTaskDialog open {...props} />
    </Provider>,
  )
  expect(screen.getByPlaceholderText('Task title')).toHaveValue('')
})
