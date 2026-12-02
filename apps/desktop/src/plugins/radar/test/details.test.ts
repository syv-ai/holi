/**
 * An item opened whole: its text read from its source when opened, the
 * task's description without its title, the part of a note its checkbox
 * stands in, a meeting's minutes, the mail thread, the description on
 * GitHub; nothing for a source with no more to say.
 */
import { describe, expect, it } from 'vitest'
import { detailsReader, type DetailsDeps } from '../main/details'
import type { Item } from '../shared/rank'

const item = (over: Partial<Item>): Item => ({
  id: 'x',
  signalId: 'x',
  source: 'tasks',
  kind: 'task',
  title: 'x',
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

function reader(over: Partial<DetailsDeps> = {}, files: Record<string, string> = {}) {
  const calls: unknown[] = []
  const read = detailsReader({
    readVault: async (path) => files[path] ?? null,
    call: async (name, params) => {
      calls.push([name, params])
      return {
        messages: [{ from: { name: 'Adam', email: 'a@x.dk' }, date: '1 Dec', body: 'The offer?' }],
      }
    },
    githubBody: async () => null,
    ...over,
  })
  return { read, calls }
}

describe('the text of an item', () => {
  it("is a task's description, without the heading that is its title", async () => {
    const { read } = reader(
      {},
      { 'Tasks/t.md': '---\ntags: [radar]\n---\n\n# Send Adam the offer\n\nThe revised one.\n' },
    )
    expect(await read(item({ path: 'Tasks/t.md' }))).toEqual({
      from: 'The task',
      text: 'The revised one.',
      markdown: true,
    })
  })

  it('is nothing for a task with no description', async () => {
    const { read } = reader({}, { 'Tasks/t.md': '---\n---\n\n# Just a title\n' })
    expect(await read(item({ path: 'Tasks/t.md' }))).toBeNull()
  })

  it('is the part of the note its checkbox stands in', async () => {
    const note = '# Day\n\n## Holi\n- [ ] ship it\n  - with notes\n\n## Other\n- [ ] not this\n'
    const { read } = reader({}, { 'Daily/d.md': note })
    expect(
      await read(item({ source: 'notes', kind: 'checkbox', title: 'ship it', path: 'Daily/d.md' })),
    ).toEqual({ from: 'The note', text: '## Holi\n- [ ] ship it\n  - with notes', markdown: true })
  })

  it("is a meeting's minutes, kept local or not", async () => {
    const { read } = reader({}, { 'M/a.meeting/minutes.local.md': '# Standup\n\nWe agreed.' })
    expect(await read(item({ source: 'meetings', kind: 'message', path: 'M/a.meeting' }))).toEqual({
      from: 'The minutes',
      text: '# Standup\n\nWe agreed.',
      markdown: true,
    })
  })

  it("is the mail thread, by the thread's id", async () => {
    const { read, calls } = reader()
    const mail = await read(
      item({ id: 'mail:t1#0', signalId: 'mail:t1', source: 'mail', kind: 'message' }),
    )
    expect(calls).toEqual([['google.thread', { id: 't1' }]])
    expect(mail).toEqual({
      from: 'The latest mail',
      text: 'From Adam, 1 Dec:\nThe offer?',
      markdown: false,
    })
  })

  it('is the description on GitHub, for a review too', async () => {
    const asked: string[] = []
    const { read } = reader({
      githubBody: async (id) => {
        asked.push(id)
        return 'Fixes the sync.'
      },
    })
    expect(
      await read(item({ signalId: 'github:review:PR_1', source: 'github', kind: 'review' })),
    ).toEqual({ from: 'On GitHub', text: 'Fixes the sync.', markdown: true })
    expect(asked).toEqual(['PR_1'])
  })

  it('is nothing for a source with no more to say', async () => {
    const { read } = reader()
    expect(await read(item({ source: 'dash', kind: 'dash-task' }))).toBeNull()
  })
})

it('makes runs of blank lines one, spaces and carriage returns included', async () => {
  const { read } = reader({
    call: async () => ({
      messages: [
        { from: { name: 'Jon', email: 'j@x.dk' }, date: 'd', body: 'Hej\r\n\u00a0\r\n \n\nVh Jon' },
      ],
    }),
  })
  expect((await read(item({ signalId: 'mail:t', source: 'mail', kind: 'message' })))?.text).toBe(
    'From Jon, d:\nHej\n\nVh Jon',
  )
})
