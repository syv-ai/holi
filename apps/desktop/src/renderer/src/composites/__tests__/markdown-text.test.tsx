/**
 * Someone else's Markdown, shown read-only: http(s) links open in the
 * browser, any other link is its words, raw HTML is never HTML, and a task
 * list's boxes say whether they are ticked.
 */
import { render, screen } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { MarkdownText } from '../markdown-text'

test('opens http(s) links externally and never renders HTML', async () => {
  const openExternal = vi.fn(async () => {})
  Object.assign(window, { holi: { ...(window as { holi?: object }).holi, openExternal } })
  const body = [
    '## Fixes',
    '- See [the PR](https://github.com/syv-ai/holi/pull/1)',
    '- [bad](javascript:alert(1)) <img src=x onerror=alert(1)>',
  ].join('\n')
  const { container } = render(<MarkdownText body={body} />)

  await userEvent.click(screen.getByRole('button', { name: 'the PR' }))
  expect(openExternal).toHaveBeenCalledWith('https://github.com/syv-ai/holi/pull/1')
  expect(screen.queryByRole('button', { name: 'bad' })).toBeNull()
  expect(container.querySelector('img')).toBeNull()
  expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
})

test("shows a task list's boxes as ticked or not", () => {
  render(<MarkdownText body={'- [ ] ship it\n- [x] test it'} />)
  expect(screen.getByRole('img', { name: 'Not done' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Done' })).toBeInTheDocument()
  expect(screen.getByText('ship it')).toBeInTheDocument()
})
