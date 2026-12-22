import { emptyVaultSnapshot } from '@holi/shared'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import { createStore, Provider } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'

import { checkedEditor } from '@/test/checked-editor'

import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'
import { vimCodeEditingAtom } from '@/state/preferences'

import { DocumentView } from '../document-view'
import { extraSelections } from '../multi-cursor'
import { addImageCaption } from '../rich-text/document-figure'

Element.prototype.getAnimations ??= () => []
Range.prototype.getBoundingClientRect ??= () => new DOMRect()
Range.prototype.getClientRects ??= () =>
  ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator],
  }) as unknown as DOMRectList
Element.prototype.scrollIntoView ??= () => undefined
document.elementFromPoint ??= () => null

const files = new Map<string, string>()

vi.mock('@/lib/trpc', () => ({
  trpc: {
    notes: {
      read: {
        query: ({ path }: { path: string }) => Promise.resolve(files.get(path) ?? ''),
      },
      write: {
        mutate: (input: { path: string; text: string }) => {
          files.set(input.path, input.text)
          return Promise.resolve({ ok: true })
        },
      },
    },
    history: { list: { query: () => Promise.resolve([]) } },
    github: { fileContributors: { query: () => Promise.resolve([]) } },
    cap: { run: { mutate: () => Promise.resolve({ ok: true }) } },
  },
}))

vi.mock('@/state/agent-service', async () => {
  const { atom } = await import('jotai')
  return {
    useAgentService: () => null,
    showAgentSessionAtom: atom(null, () => undefined),
    __sessions: atom([]),
  }
})

const PATH = 'notes/Plan.md'
let store: ReturnType<typeof createStore>

beforeEach(() => {
  files.clear()
  store = createStore()
  store.set(vimCodeEditingAtom, false)
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [{ path: PATH, kind: 'note', updatedAt: '2026-10-23T10:00:00Z' }],
  } as never)
})

async function open(text: string) {
  files.set(PATH, text)
  render(
    <Provider store={store}>
      <DocumentView path={PATH} onOpen={() => undefined} />
    </Provider>,
  )
  const box = await screen.findByRole('textbox', { name: 'Plan document' })
  const editor = checkedEditor((box as HTMLElement & { editor: Editor }).editor)
  box.focus()
  return { box, editor }
}

const selected = (editor: Editor) => {
  const { from, to } = editor.state.selection
  return editor.state.doc.textBetween(from, to)
}

const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(target, { key, ...init })

test('Vim slash confirms an incremental search and n/N wrap without editing the note', async () => {
  store.set(vimCodeEditingAtom, true)
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, '/')
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await user.type(field, 'cat')
  expect(await screen.findByText('2 of 3')).toBeInTheDocument()
  expect(editor.state.selection.from).toBe(9)
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
  await waitFor(() => expect(box).toHaveFocus())
  expect(box).toHaveAttribute('data-vim-mode', 'normal')
  press(box, 'n')
  expect(editor.state.selection.from).toBe(17)
  press(box, 'n')
  expect(editor.state.selection.from).toBe(1)
  press(box, 'N', { shiftKey: true })
  expect(editor.state.selection.from).toBe(17)
  expect(editor.getMarkdown().trim()).toBe('cat dog cat dog cat')
})

test('Escape cancels Vim search and retains the last confirmed query', async () => {
  store.set(vimCodeEditingAtom, true)
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, '/')
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'cat')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveFocus())
  press(box, '/')
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'dog')
  expect(selected(editor)).toBe('dog')
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
  await waitFor(() => expect(box).toHaveFocus())
  expect(editor.state.selection.from).toBe(9)
  expect(selected(editor)).toBe('cat')
  press(box, 'n')
  expect(editor.state.selection.from).toBe(17)
  expect(selected(editor)).toBe('cat')
  expect(editor.getMarkdown().trim()).toBe('cat dog cat dog cat')
})

test('Escape from the editor cancels an unconfirmed Vim query', async () => {
  store.set(vimCodeEditingAtom, true)
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, '/')
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'cat')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveFocus())
  press(box, '/')
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'dog')
  box.focus()
  press(box, 'Escape')
  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
  press(box, 'n')
  expect(selected(editor)).toBe('cat')
})

test('Vim search can take over an already open ordinary find query', async () => {
  store.set(vimCodeEditingAtom, true)
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, 'f', { ctrlKey: true })
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'cat')
  box.focus()
  press(box, '/')
  const field = await screen.findByRole('textbox', { name: 'Find' })
  expect(field).toHaveValue('cat')
  await waitFor(() => expect(field).toHaveFocus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveFocus())
  press(box, 'n')
  expect(editor.state.selection.from).toBe(17)
  expect(selected(editor)).toBe('cat')
})

test('Vim n skips a match under a collapsed caret', async () => {
  store.set(vimCodeEditingAtom, true)
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, '/')
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'cat')
  await user.keyboard('{Enter}')
  await waitFor(() => expect(box).toHaveFocus())
  press(box, '0')
  expect(editor.state.selection.empty).toBe(true)
  expect(editor.state.selection.from).toBe(1)
  press(box, 'n')
  expect(editor.state.selection.from).toBe(9)
  expect(selected(editor)).toBe('cat')
})

test('Ctrl+F opens the bar seeded from the selection, with the count', async () => {
  const { box, editor } = await open('alpha beta alpha gamma Alpha\n')
  act(() => {
    editor.commands.setTextSelection({ from: 1, to: 6 })
  })
  expect(press(box, 'f', { ctrlKey: true })).toBe(false)

  const field = await screen.findByRole('textbox', { name: 'Find' })
  expect(field).toHaveValue('alpha')
  await waitFor(() => expect(field).toHaveFocus())
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()
  expect(box.querySelectorAll('.ProseMirror-search-match')).toHaveLength(2)
  expect(box.querySelectorAll('.ProseMirror-active-search-match')).toHaveLength(1)
})

async function openFromSidebar(split?: { focused: boolean }) {
  files.set(PATH, 'alpha beta alpha\n')
  render(
    <Provider store={store}>
      <button type="button">Plan</button>
      <section data-pane="doc" data-pane-focused={split?.focused || undefined}>
        <DocumentView path={PATH} onOpen={() => undefined} focused={split?.focused ?? true} />
      </section>
      {split ? <section data-pane="other" data-pane-focused={!split.focused || undefined} /> : null}
    </Provider>,
  )
  const box = await screen.findByRole('textbox', { name: 'Plan document' })
  checkedEditor((box as HTMLElement & { editor: Editor }).editor)
  const row = screen.getByRole('button', { name: 'Plan' })
  row.focus()
  return row
}

test('Ctrl+F finds in the document in front while focus is in the sidebar', async () => {
  const row = await openFromSidebar()
  expect(press(row, 'f', { ctrlKey: true })).toBe(false)
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await waitFor(() => expect(field).toHaveFocus())
})

test('in a split, Ctrl+F from the sidebar finds only in the focused view', async () => {
  const row = await openFromSidebar({ focused: false })
  expect(press(row, 'f', { ctrlKey: true })).toBe(true)
  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
})

test('a selection over two blocks does not seed, and No results says so', async () => {
  const user = userEvent.setup()
  const { box, editor } = await open('one\n\ntwo\n')
  act(() => {
    editor.commands.setTextSelection({ from: 1, to: 8 })
  })
  press(box, 'f', { ctrlKey: true })
  const field = await screen.findByRole('textbox', { name: 'Find' })
  expect(field).toHaveValue('')
  await user.type(field, 'three')
  expect(await screen.findByText('No results')).toBeInTheDocument()
})

test('find searches text inside a native image caption in the document view', async () => {
  const user = userEvent.setup()
  const { box, editor } = await open('![cat](../assets/cat.png)\n')
  act(() => {
    expect(addImageCaption(editor, 0)).toBe(true)
    editor.commands.insertContent('searchable caption')
  })
  press(box, 'f', { ctrlKey: true })
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await user.type(field, 'searchable')
  expect(await screen.findByText('1 of 1')).toBeInTheDocument()
  expect(box.querySelector('.ProseMirror-active-search-match')).toHaveTextContent('searchable')
})

test('Enter and Shift+Enter step through matches; Escape gives the match back', async () => {
  const user = userEvent.setup()
  const { box, editor } = await open('cat dog cat dog cat\n')
  press(box, 'f', { ctrlKey: true })
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await user.type(field, 'cat')
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()

  await user.keyboard('{Enter}')
  expect(await screen.findByText('2 of 3')).toBeInTheDocument()
  await user.keyboard('{Enter}')
  expect(await screen.findByText('3 of 3')).toBeInTheDocument()
  await user.keyboard('{Enter}')
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()
  await user.keyboard('{Shift>}{Enter}{/Shift}')
  expect(await screen.findByText('3 of 3')).toBeInTheDocument()
  await user.keyboard('{Control>}g{/Control}')
  expect(await screen.findByText('1 of 3')).toBeInTheDocument()

  await user.keyboard('{Control>}f{/Control}')
  expect(field).toHaveFocus()
  expect(field).toHaveValue('cat')
  expect((field as HTMLInputElement).selectionStart).toBe(0)
  expect((field as HTMLInputElement).selectionEnd).toBe(3)

  await user.keyboard('{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
  expect(editor.state.selection.from).toBe(1)
  expect(selected(editor)).toBe('cat')
  expect(box.querySelectorAll('.ProseMirror-search-match')).toHaveLength(0)
  await waitFor(() => expect(editor.view.hasFocus()).toBe(true))
})

test('Vim Escape closes find from the editor without changing the match or document', async () => {
  store.set(vimCodeEditingAtom, true)
  const { box, editor } = await open('alpha beta alpha\\n')
  box.focus()
  press(box, 'f', { ctrlKey: true })
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await userEvent.setup().type(field, 'beta')
  expect(await screen.findByText('1 of 1')).toBeInTheDocument()

  box.focus()
  const text = editor.getText()
  const selection = { from: editor.state.selection.from, to: editor.state.selection.to }
  press(box, 'Escape')

  expect(screen.queryByRole('textbox', { name: 'Find' })).toBeNull()
  expect(editor.getText()).toBe(text)
  expect(editor.state.selection.from).toBe(selection.from)
  expect(editor.state.selection.to).toBe(selection.to)
  expect(box).toHaveAttribute('data-vim-mode', 'normal')
})

test('match case, whole word and regex change the matches', async () => {
  const user = userEvent.setup()
  const { box } = await open('Note notes note notebook\n')
  press(box, 'f', { ctrlKey: true })
  const field = await screen.findByRole('textbox', { name: 'Find' })
  await user.type(field, 'note')
  expect(await screen.findByText('1 of 4')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Match case' }))
  expect(await screen.findByText(/of 3$/)).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Match whole word' }))
  expect(await screen.findByText('1 of 1')).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Match whole word' }))
  await user.click(screen.getByRole('button', { name: 'Match case' }))
  await user.click(screen.getByRole('button', { name: 'Use regular expression' }))
  await user.clear(field)
  await user.type(field, 'notes?\\b')
  expect(await screen.findByText(/of 3$/)).toBeInTheDocument()
})

test('replace all rewrites every match', async () => {
  const user = userEvent.setup()
  const { box, editor } = await open('red, red and red\n')
  press(box, 'f', { ctrlKey: true })
  await user.type(await screen.findByRole('textbox', { name: 'Find' }), 'red')
  await user.click(screen.getByRole('button', { name: 'Show replace' }))
  await user.type(screen.getByRole('textbox', { name: 'Replace' }), 'blue')
  await user.click(screen.getByRole('button', { name: 'Replace all' }))
  expect(editor.getMarkdown().trim()).toBe('blue, blue and blue')
  expect(await screen.findByText('No results')).toBeInTheDocument()
})

test('Ctrl+D with a caret selects the word under it', async () => {
  const { box, editor } = await open('hello world\n')
  act(() => {
    editor.commands.setTextSelection(9)
  })
  expect(press(box, 'd', { ctrlKey: true })).toBe(false)
  expect(selected(editor)).toBe('world')
  expect(editor.getMarkdown().trim()).toBe('hello world')
})

test('Ctrl+D adds the next occurrence, and typing edits every selection', async () => {
  const { box, editor } = await open('foo bar foo\n\nbaz foo foobar\n')
  act(() => {
    editor.commands.setTextSelection(2)
  })
  press(box, 'd', { ctrlKey: true })
  press(box, 'd', { ctrlKey: true })
  press(box, 'd', { ctrlKey: true })
  press(box, 'd', { ctrlKey: true })
  expect(extraSelections(editor.state)).toHaveLength(2)
  expect(selected(editor)).toBe('foo')
  expect(box.querySelectorAll('.rich-text-extra-selection')).toHaveLength(2)

  press(box, 'q')
  press(box, 'x')
  expect(editor.getMarkdown().trim()).toBe('qx bar qx\n\nbaz qx foobar')
  expect(box.querySelectorAll('.rich-text-extra-caret')).toHaveLength(2)

  press(box, 'Backspace')
  expect(editor.getMarkdown().trim()).toBe('q bar q\n\nbaz q foobar')

  press(box, 'Escape')
  expect(extraSelections(editor.state)).toHaveLength(0)
  act(() => {
    editor.commands.insertContent('!')
  })
  expect(editor.getMarkdown().trim()).toBe('q bar q\n\nbaz q! foobar')
})

test('Ctrl+D from a selection matches inside words too', async () => {
  const { box, editor } = await open('in pin tin\n')
  act(() => {
    editor.commands.setTextSelection({ from: 1, to: 3 })
  })
  press(box, 'd', { ctrlKey: true })
  press(box, 'd', { ctrlKey: true })
  expect(extraSelections(editor.state)).toHaveLength(2)
})

test('Shift+Alt+Down duplicates the block', async () => {
  const { box, editor } = await open('first\n\nsecond\n')
  act(() => {
    editor.commands.setTextSelection(2)
  })
  expect(press(box, 'ArrowDown', { shiftKey: true, altKey: true })).toBe(false)
  expect(editor.getMarkdown().trim()).toBe('first\n\nfirst\n\nsecond')
})
