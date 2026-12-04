import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useMailListViewport } from '../renderer/mail/use-mail-list-viewport'

let viewportHeight = 336
let rowHeight = 112
const observers = new Set<() => void>()
beforeEach(() => {
  viewportHeight = 336
  rowHeight = 112
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
        observers.add(callback)
      }
      observe() {}
      disconnect() {
        observers.delete(this.callback)
      }
    },
  )
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.slot === 'scroll-area-viewport' ? viewportHeight : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ height: rowHeight }) as DOMRect,
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  observers.clear()
})

function List({
  ids,
  visible = true,
  scope = 'inbox',
}: {
  ids: string[]
  visible?: boolean
  scope?: string
}) {
  const [count, report] = useState<number | null>(null)
  const { viewportRef, rowRef } = useMailListViewport(visible, ids, scope, report)
  return (
    <div ref={viewportRef}>
      <output aria-label="Row demand">{count ?? 'unmeasured'}</output>
      <div data-slot="scroll-area-viewport" aria-label="Mail viewport">
        {ids.map((id, index) => (
          <div key={id} id={id} ref={index === 0 ? rowRef : undefined}>
            {id}
          </div>
        ))}
      </div>
    </div>
  )
}

test('mail demand follows measured geometry and never starts from hidden or zero geometry', () => {
  const view = render(<List ids={['a']} visible={false} />)
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('unmeasured')
  view.rerender(<List ids={['a']} />)
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('3')
  viewportHeight = 500
  act(() => {
    for (const notify of observers) notify()
  })
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('5')
  viewportHeight = 0
  act(() => {
    for (const notify of observers) notify()
  })
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('unmeasured')
})

test('new rows preserve the current scroll anchor and navigation resets it', () => {
  const view = render(<List ids={['a', 'b', 'c', 'd']} />)
  const viewport = screen.getByLabelText('Mail viewport')
  viewport.scrollTop = 130
  fireEvent.scroll(viewport)
  view.rerender(<List ids={['new', 'a', 'b', 'c', 'd']} />)
  expect(viewport.scrollTop).toBe(242)
  view.rerender(<List ids={['new', 'a', 'b', 'c', 'd']} />)
  expect(viewport.scrollTop).toBe(242)
  view.rerender(<List ids={['new', 'b', 'c', 'd']} />)
  expect(viewport.scrollTop).toBe(130)
  view.rerender(<List ids={['x', 'y']} scope="sent" />)
  expect(viewport.scrollTop).toBe(0)
})

test('empty pages retain measured row capacity for continuation', () => {
  const view = render(<List ids={['a']} />)
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('3')
  view.rerender(<List ids={[]} />)
  expect(screen.getByLabelText('Row demand')).toHaveTextContent('3')
})
