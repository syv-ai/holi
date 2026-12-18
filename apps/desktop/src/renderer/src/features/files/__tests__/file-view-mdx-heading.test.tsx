import {
  createFileViewStore,
  historyList,
  lastStore,
  mdxStatus,
  read,
  setup,
  typeInto,
  write,
} from '@/test/file-view-fixture'
import { Provider } from 'jotai'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import { act, render, screen, waitFor } from '@/test/render'
import { pendingHeadingAtom } from '@/state/open-document'
import { FileView } from '../file-view'

const PATH = 'notes/page.mdx'
const TEXT =
  '# Overview\n\n```md\n## Notes\n```\n\n## Notes\n\nFirst section\n\n## Notes\n\nSecond section\n'
const editor = () => EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-content')!)!

beforeEach(() => {
  read.mockResolvedValue(TEXT)
  write.mockResolvedValue(undefined)
  historyList.mockResolvedValue([])
  mdxStatus.mockResolvedValue({ trusted: false, identityAvailable: true, context: 'unapproved' })
})

test('a heading requested before loading lands Source on the duplicate anchor outside a fence', async () => {
  const store = createFileViewStore(PATH, false)
  store.set(pendingHeadingAtom, { path: PATH, heading: 'notes-1' })
  render(
    <Provider store={store}>
      <FileView path={PATH} />
    </Provider>,
  )
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveFocus())
  expect(screen.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true')
  expect(editor().state.selection.main).toMatchObject({
    anchor: TEXT.lastIndexOf('## Notes'),
    head: TEXT.lastIndexOf('## Notes'),
  })
  expect(editor().state.doc.toString()).toBe(TEXT)
  expect(write).not.toHaveBeenCalled()
})

test('a retained Preview reveals Source before focusing the heading in the current draft and keeps undo', async () => {
  setup(PATH)
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Overview'))
  const retained = editor()
  const draft = `${TEXT}\n## Next steps (Q3)\n\nUnpublished plans\n`
  await act(() => typeInto(draft))
  act(() => retained.dispatch({ selection: { anchor: 2, head: 8 } }))
  await userEvent.click(screen.getByRole('tab', { name: 'Preview' }))
  await screen.findByText('Preview is unavailable')
  expect(retained.contentDOM).not.toBeVisible()
  expect(retained.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  const sourceVisibleAtFocus: boolean[] = []
  retained.contentDOM.addEventListener('focus', () => {
    sourceVisibleAtFocus.push(retained.contentDOM.closest('[hidden]') === null)
  })
  act(() => lastStore.set(pendingHeadingAtom, { path: PATH, heading: 'Next steps (Q3)' }))
  await waitFor(() => expect(retained.contentDOM).toHaveFocus())
  expect(sourceVisibleAtFocus).toEqual([true])
  expect(screen.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true')
  expect(retained.contentDOM).toBeVisible()
  expect(editor()).toBe(retained)
  expect(retained.state.selection.main).toMatchObject({
    anchor: draft.indexOf('## Next steps'),
    head: draft.indexOf('## Next steps'),
  })
  expect(retained.state.doc.toString()).toBe(draft)
  act(() => expect(undo(retained)).toBe(true))
  expect(retained.state.doc.toString()).toBe(TEXT)
})

test('a hidden or unfocused retained view leaves the heading for the focused visible view', async () => {
  const result = setup(PATH)
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Overview'))
  const retained = editor()
  act(() => retained.dispatch({ selection: { anchor: 2, head: 8 } }))
  const tree = (visible: boolean, focused: boolean) => (
    <Provider store={lastStore}>
      <FileView path={PATH} visible={visible} focused={focused} />
    </Provider>
  )
  result.rerender(tree(false, false))
  act(() => lastStore.set(pendingHeadingAtom, { path: PATH, heading: 'notes-1' }))
  expect(retained.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  result.rerender(tree(true, false))
  expect(retained.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  result.rerender(tree(true, true))
  await waitFor(() => expect(retained.contentDOM).toHaveFocus())
  expect(retained.state.selection.main.anchor).toBe(TEXT.lastIndexOf('## Notes'))
})

test('headings for other files or absent headings leave the source selection and buffer alone', async () => {
  setup(PATH)
  await waitFor(() => expect(document.querySelector('.cm-content')).toHaveTextContent('# Overview'))
  const retained = editor()
  act(() => retained.dispatch({ selection: { anchor: 2, head: 8 } }))
  act(() => lastStore.set(pendingHeadingAtom, { path: 'other.mdx', heading: 'notes' }))
  expect(retained.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  act(() => lastStore.set(pendingHeadingAtom, { path: PATH, heading: 'missing' }))
  expect(retained.state.selection.main).toMatchObject({ anchor: 2, head: 8 })
  expect(retained.state.doc.toString()).toBe(TEXT)
  expect(write).not.toHaveBeenCalled()
})
