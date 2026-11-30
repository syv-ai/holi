import { expect, test } from 'vitest'
import { holisRenderer } from '../renderer'

test('the Holi dialogs stay mounted as a shell drawer while other entrypoints are unavailable', () => {
  expect(holisRenderer.drawers).toHaveLength(1)
})
