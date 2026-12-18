import { expect, test } from 'vitest'
import { render } from '@/test/render'
import { Churn } from '../churn'

test('shows both counts', () => {
  const { container } = render(<Churn added={40} removed={3} />)
  expect(container.textContent).toBe('+40 −3')
})

test('omits the side that is zero rather than printing +0', () => {
  expect(render(<Churn added={12} removed={0} />).container.textContent).toBe('+12')
  expect(render(<Churn added={0} removed={7} />).container.textContent).toBe('−7')
})

test('renders nothing at all when a commit has no diff of its own', () => {
  const { container } = render(<Churn added={0} removed={0} />)
  expect(container.textContent).toBe('')
})

test('uses the diff FOREGROUND tokens, not the tint ones', () => {
  const { container } = render(<Churn added={1} removed={1} />)
  const classes = [...container.querySelectorAll('span')].map((s) => s.className).join(' ')

  expect(classes).toContain('text-diff-added-foreground')
  expect(classes).toContain('text-diff-removed-foreground')
  expect(classes).not.toMatch(/text-diff-added(?![-\w])/)
})
