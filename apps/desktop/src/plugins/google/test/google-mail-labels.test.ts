import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMailLabels } from '../main/mail-labels'
import type { MailLabelState } from '../shared/mail-labels'

const roots: string[] = []
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

async function labels() {
  const root = await mkdtemp(join(tmpdir(), 'holi-mail-labels-'))
  roots.push(root)
  return createMailLabels(root)
}

describe('personal mail labels', () => {
  it('keeps manual choices against suggestions, preserves unrelated labels on completion', async () => {
    const coordinator = await labels()
    const prefs = await coordinator.preferences('connection')
    await coordinator.setPreferences(
      'connection',
      { enabled: prefs.enabled, automatic: true, approvedProvider: 'claude' },
      prefs.revision,
      'claude',
    )
    let state: MailLabelState = await coordinator.change('connection', 'thread', 'fyi', true, 0)
    state = await coordinator.change('connection', 'thread', 'reply-needed', false, state.revision)
    state = await coordinator.suggest(
      'connection',
      'thread',
      ['reply-needed', 'decision-needed', 'notification'],
      state.revision,
    )
    expect(state.labels).toEqual(['decision-needed', 'notification', 'fyi'])
    state = await coordinator.complete('connection', 'thread', state.revision)
    expect(state.labels).toEqual(['notification', 'fyi'])
    const reopened = await createMailLabels(rootOf(coordinator))
    expect((await reopened.read('connection', 'thread')).labels).toEqual(['notification', 'fyi'])
  })
})

function rootOf(_coordinator: ReturnType<typeof createMailLabels>) {
  return roots.at(-1)!
}
