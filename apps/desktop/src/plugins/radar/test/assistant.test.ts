/**
 * The Radar assistant's briefs (renderer/assistant.ts): every change carries
 * its scope as one shell word, whatever the project is called, and the
 * question verb names the flag `radar.ask` reads.
 */
import { describe, expect, it } from 'vitest'
import { commandPrompt, threadPrompt } from '../renderer/assistant'
import type { Item } from '../shared/rank'

const item: Item = {
  id: 'tasks:reply',
  signalId: 'tasks:reply',
  source: 'tasks',
  kind: 'task',
  title: 'Reply to Simon',
  reason: 'Due today',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-08T08:00:00Z',
}

describe('the briefs', () => {
  it('quote the scope as one shell word, spaces and both quote kinds included', () => {
    const scope = `project:Anna's "big" plan`
    const prompt = threadPrompt({ id: scope, title: 'x', kind: 'project' }, [], 'hi')
    expect(prompt).toContain(`--by chat --scope 'project:Anna'\\''s "big" plan'`)
    expect(prompt).toContain(`holi radar ask 'project:Anna'\\''s "big" plan' "<question>"`)
  })

  it('name the flag the question verb reads', () => {
    const prompt = commandPrompt(item, 'tell him yes', { scope: 'all', kase: null })
    expect(prompt).toContain('--itemId <id>')
    expect(prompt).not.toContain('--item <id>')
    expect(prompt).toContain(`--scope 'all'`)
  })
})
