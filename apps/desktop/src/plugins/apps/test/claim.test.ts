import { emptyVaultSnapshot } from '@holi/shared'
import { expect, test, vi } from 'vitest'
import { APP_CLAIM, APP_SURFACE } from '../renderer/surface'
import { NEW_APP_ASK_MAX } from '../shared/new-app-prompt'

const init = vi.hoisted(() => vi.fn(async (_remote: string, _p: unknown) => ({ created: [] })))
const newPrompt = vi.hoisted(() =>
  vi.fn(async (_remote: string, _p: unknown) => ({ ok: true as const, prompt: 'built in main' })),
)
vi.mock('../renderer/apps-cap', () => ({ appsCap: { init, newPrompt } }))

const snapshot = (...files: string[]) => ({
  ...emptyVaultSnapshot(),
  files: files.map((path) => ({ path, updatedAt: '' })),
})

test('offers Finish this app only to a bundle with an entry and no manifest', () => {
  const finish = APP_CLAIM.rowMenu!.find((i) => i.label === 'Finish this app')!
  expect(finish.when!('A.app', snapshot('A.app/index.html'))).toBe(true)
  expect(finish.when!('A.app', snapshot('A.app/index.html', 'A.app/app.yaml'))).toBe(false)
  expect(finish.when!('A.app', snapshot('A.app/app.yaml'))).toBe(false)
})

test("the surface's New app carries main's bound and hands main the vault, the folder and the text", async () => {
  const slot = APP_SURFACE.newPrompt!
  expect(slot.maxLength).toBe(NEW_APP_ASK_MAX)
  expect(await slot.make('o/r', { parent: 'Finance', ask: 'a burndown' })).toEqual({
    ok: true,
    prompt: 'built in main',
  })
  expect(newPrompt).toHaveBeenCalledWith('o/r', { parent: 'Finance', ask: 'a burndown' })
})
