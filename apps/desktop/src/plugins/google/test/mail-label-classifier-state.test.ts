import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createMailLabelClassifierState } from '../main/mail-label-classifier-state'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('atomically claims work before spending, rate limits all accounts in a vault and preserves claims across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mail-classifier-state-'))
  directories.push(dir)
  const first = createMailLabelClassifierState(dir)
  const second = createMailLabelClassifierState(dir)
  for (const id of ['one', 'two'])
    await first.update((state) => {
      state.candidates = [{ messageId: 'a', threadId: 'a', historyId: '10' }]
      state.historyId = '10'
    }, id)
  const outcomes = await Promise.all([
    first.claim('one', ['a'], 1_000_000, 'owner/repo'),
    second.claim('two', ['a'], 1_000_000, 'owner/repo'),
  ])
  expect(outcomes.filter(Boolean)).toHaveLength(1)
  const restarted = createMailLabelClassifierState(dir)
  const winner = outcomes[0] ? 'one' : 'two'
  const loser = outcomes[0] ? 'two' : 'one'
  expect(await restarted.claim(winner, ['a'], 2_000_000, 'owner/repo')).toBe(false)
  expect(await restarted.claim(loser, ['a'], 1_299_999, 'owner/repo')).toBe(false)
  expect(await restarted.claim(loser, ['a'], 1_300_000, 'owner/repo')).toBe(true)
})

it('purges permanently removed connections without erasing another connection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mail-classifier-purge-'))
  directories.push(dir)
  const state = createMailLabelClassifierState(dir)
  await state.update((s) => {
    s.historyId = '20'
  }, 'removed')
  await state.update((s) => {
    s.historyId = '30'
  }, 'kept')
  await state.purge('removed')
  const reopened = createMailLabelClassifierState(dir)
  expect((await reopened.read('removed')).historyId).toBeUndefined()
  expect((await reopened.read('kept')).historyId).toBe('30')
})
