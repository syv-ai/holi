import { EditorView } from '@codemirror/view'
import { render } from '@/test/render'
import { afterEach, expect, test, vi } from 'vitest'
import { DiffView } from '@/composites/diff-view'

const BEFORE = 'one\ntwo\nthree\n'
const AFTER = 'one\nCHANGED\nthree\n'

const mergeButtons = (root: HTMLElement) =>
  [...root.querySelectorAll('button')].map((b) => b.getAttribute('name') ?? '')

const press = (button: HTMLButtonElement) =>
  button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))

test('is read-only and shows no merge controls without onResolve', () => {
  const { container } = render(<DiffView before={BEFORE} after={AFTER} />)
  const content = container.querySelector('.cm-content')
  expect(content).not.toBeNull()
  expect(content!.getAttribute('contenteditable')).not.toBe('true')
  expect(mergeButtons(container)).toEqual([])
})

test('offers merge controls when a resolver is given', () => {
  const { container } = render(<DiffView before={BEFORE} after={AFTER} onResolve={() => {}} />)
  expect(container.querySelector('.cm-content')!.getAttribute('contenteditable')).toBe('true')
  expect(mergeButtons(container)).toContain('reject')
  expect(mergeButtons(container)).toContain('accept')
})

test('rejecting the only chunk hands back the original text', () => {
  const onResolve = vi.fn()
  const { container } = render(<DiffView before={BEFORE} after={AFTER} onResolve={onResolve} />)
  const reject = container.querySelector<HTMLButtonElement>('button[name="reject"]')
  expect(reject, 'no reject control rendered').not.toBeNull()
  press(reject!)
  expect(onResolve).toHaveBeenCalled()
  expect(onResolve.mock.calls.at(-1)![0]).toBe(BEFORE)
})

test('does not rebuild the view when the resolver identity changes', () => {
  const { container, rerender } = render(
    <DiffView before={BEFORE} after={AFTER} onResolve={() => {}} />,
  )
  const first = container.querySelector('.cm-editor')
  rerender(<DiffView before={BEFORE} after={AFTER} onResolve={() => {}} />)
  expect(container.querySelector('.cm-editor')).toBe(first)
})

afterEach(() => document.documentElement.removeAttribute('data-theme'))

const viewIn = (root: HTMLElement): EditorView => {
  const view = EditorView.findFromDOM(root.querySelector<HTMLElement>('.cm-editor')!)
  expect(view, 'no EditorView mounted').not.toBeNull()
  return view!
}

test('takes its colour mode from the root stamp, not from a hardcoded flag', () => {
  document.documentElement.setAttribute('data-theme', 'light')
  const { container } = render(<DiffView before={BEFORE} after={AFTER} />)
  expect(viewIn(container).state.facet(EditorView.darkTheme)).toBe(false)
})

test('takes anything that is not light as dark', () => {
  const { container } = render(<DiffView before={BEFORE} after={AFTER} />)
  expect(viewIn(container).state.facet(EditorView.darkTheme)).toBe(true)
})

test('follows a theme flip while a diff is open', async () => {
  const { container } = render(<DiffView before={BEFORE} after={AFTER} />)
  const view = viewIn(container)
  expect(view.state.facet(EditorView.darkTheme)).toBe(true)
  document.documentElement.setAttribute('data-theme', 'light')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(view.state.facet(EditorView.darkTheme)).toBe(false)
})
