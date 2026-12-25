import { render, screen } from '@/test/render'
import { expect, test } from 'vitest'
import { General } from '../renderer/holi-settings-general'
import type { HoliSummary } from '../renderer/state'

const holi = (edits: Partial<HoliSummary>): HoliSummary => ({
  path: '.holi/holis/proposal/holi.yaml',
  dir: '.holi/holis/proposal',
  id: 'proposal',
  local: false,
  folder: true,
  name: 'Proposal',
  status: 'invalid',
  provider: 'claude',
  runs: [],
  ...edits,
})

test('removal confirmation reflects link, folder and local-file scope', () => {
  const { rerender } = render(<General holi={holi({})} onError={() => {}} />)
  expect(screen.getByText(/Its folder leaves the vault/)).toBeTruthy()

  rerender(<General holi={holi({ local: true })} onError={() => {}} />)
  expect(screen.getByText(/Its folder, soul and memory are only on this machine/)).toBeTruthy()

  rerender(<General holi={holi({ folder: false, local: true })} onError={() => {}} />)
  expect(screen.getByText(/Its file is only on this machine/)).toBeTruthy()

  rerender(<General holi={holi({ link: true, local: true })} onError={() => {}} />)
  expect(screen.getByText(/Only the link leaves the vault/)).toBeTruthy()
})
