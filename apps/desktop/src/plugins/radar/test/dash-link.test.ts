/**
 * A Dash task Radar starts for an item stays the item's: Radar remembers it,
 * and one click on the item afterwards opens that task rather than making
 * another, while a project or words of the person's own start a new one. A
 * conversation's card opens the conversation where it lives: its Dash task,
 * or the Claude app on the session.
 */
import { describe, expect, it } from 'vitest'
import { radarCapabilities, type RadarCapabilityDeps } from '../main/capabilities'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'

const item = (over: Partial<Item> = {}): Item => ({
  id: 'mail:t1',
  signalId: 'mail:t1',
  source: 'mail',
  kind: 'message',
  title: 'Answer Adam',
  reason: 'r',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

function setup(it: Item, onBranch: string | null = null) {
  const calls: unknown[][] = []
  const payload = {
    view: { now: [it], next: [], waiting: [], followUps: [], later: [], blocked: [] },
  }
  const caps = radarCapabilities({
    radar: {
      payload: async () => payload as unknown as RadarPayload,
      linkDash: async (...args: unknown[]) => {
        calls.push(['link', ...args])
        return payload as unknown as RadarPayload
      },
      unlinkDash: async (id: string) => {
        calls.push(['unlink', id])
        return payload as unknown as RadarPayload
      },
      sweep: async () => undefined,
    },
    dash: {
      start: async (...args: unknown[]) => {
        calls.push(['start', ...args.slice(1)])
        return { taskId: 'd9', created: true }
      },
      open: async (task: string) => void calls.push(['open', task]),
      archive: async (task: string) => void calls.push(['archive', task]),
    },
    conversationTask: async (session: string) => {
      calls.push(['branch of', session])
      return onBranch
    },
    openLink: async (url: string) => void calls.push(['link to', url]),
  } as unknown as RadarCapabilityDeps)
  const dash = (raw: unknown) =>
    caps['radar.dash'].run({} as never, caps['radar.dash'].params(raw) as never)
  const conversation = (raw: unknown) =>
    caps['radar.conversation'].run({} as never, caps['radar.conversation'].params(raw) as never)
  const closeDash = (raw: unknown) =>
    caps['radar.closeDash'].run({} as never, caps['radar.closeDash'].params(raw) as never)
  return { dash, conversation, closeDash, calls }
}

const chat = (over: Partial<Item> = {}) =>
  item({ id: 'chats:s1', signalId: 'chats:s1', source: 'chats', kind: 'conversation', ...over })

it('sends work to the Claude app as a new chat with the prompt written in', async () => {
  const { calls } = setup(item())
  const caps = radarCapabilities({
    openLink: async (url: string) => void calls.push(['link to', url]),
  } as unknown as RadarCapabilityDeps)
  const send = (raw: unknown) =>
    caps['radar.inClaude'].run({} as never, caps['radar.inClaude'].params(raw) as never)
  await send({ prompt: 'Only the PDF & the appendix' })
  expect(calls).toEqual([['link to', 'claude://new?q=Only%20the%20PDF%20%26%20the%20appendix']])
  await expect(send({ prompt: ' ' })).rejects.toThrow('nothing to send')
})

describe('A conversation opened', () => {
  it('opens the Dash task it is linked to', async () => {
    const { conversation, calls } = setup(chat({ dash: { task: 'd1', state: 'working' } }))
    expect(await conversation({ id: 'chats:s1' })).toEqual({ in: 'dash' })
    expect(calls).toEqual([['open', 'd1']])
  })

  it("opens the Dash task on its branch, past a linked one that's finished", async () => {
    const { conversation, calls } = setup(chat({ dash: { task: 'd1', state: 'finished' } }), 'd7')
    expect(await conversation({ id: 'chats:s1' })).toEqual({ in: 'dash' })
    expect(calls).toEqual([
      ['branch of', 's1'],
      ['open', 'd7'],
    ])
  })

  it('opens the Claude app on the session when Dash has no task for it', async () => {
    // A step it waits on is of the same session.
    const { conversation, calls } = setup(chat({ id: 'chats:s1~0', signalId: 'chats:s1~0' }))
    expect(await conversation({ id: 'chats:s1~0' })).toEqual({ in: 'claude' })
    expect(calls).toEqual([
      ['branch of', 's1'],
      ['link to', 'claude://resume?session=s1'],
    ])
  })

  it('is no answer for an item that is not a conversation', async () => {
    const { conversation } = setup(item())
    await expect(conversation({ id: 'mail:t1' })).rejects.toThrow('not a conversation')
  })
})

describe('Dash on an item', () => {
  it('remembers the task it made, told the words the person wrote', async () => {
    const { dash, calls } = setup(item())
    await dash({ id: 'mail:t1', project: 'p2', prompt: ' Only the PDF. ' })
    expect(calls).toEqual([
      ['start', 'p2', 'Only the PDF.'],
      ['link', 'mail:t1', 'd9'],
    ])
  })

  it('opens the task already going, and starts another when asked to', async () => {
    const { dash, calls } = setup(item({ dash: { task: 'd1', state: 'working' } }))
    expect(await dash({ id: 'mail:t1' })).toEqual({ taskId: 'd1', created: false })
    await dash({ id: 'mail:t1', project: 'p2' })
    expect(calls).toEqual([
      ['open', 'd1'],
      ['start', 'p2', undefined],
      ['link', 'mail:t1', 'd9'],
    ])
  })

  it('starts a new one when the last is done in Dash', async () => {
    const { dash, calls } = setup(item({ dash: { task: 'd1', state: 'finished' } }))
    await dash({ id: 'mail:t1' })
    expect(calls[0]).toEqual(['start', undefined, undefined])
  })
})

it('closes the Dash task of an item whose work went elsewhere: archived in Dash, no longer the item’s', async () => {
  const going = setup(item({ dash: { task: 'd1', state: 'working' } }))
  await going.closeDash({ id: 'mail:t1' })
  expect(going.calls).toEqual([
    ['archive', 'd1'],
    ['unlink', 'mail:t1'],
  ])
  const none = setup(item({ dash: { task: 'd1', state: 'finished' } }))
  await expect(none.closeDash({ id: 'mail:t1' })).rejects.toThrow('no Dash task is on this')
  expect(none.calls).toEqual([])
})

it("opens a mail thread in the system's Mail on its newest message, by its Message-ID", async () => {
  const calls: unknown[][] = []
  let ids = ['<a@x>', '<b+1@mail.gmail.com>']
  const caps = radarCapabilities({
    messageIds: async (thread: string) => {
      calls.push(['ids of', thread])
      return ids
    },
    openLink: async (url: string) => void calls.push(['link to', url]),
  } as unknown as RadarCapabilityDeps)
  const reveal = (raw: unknown) =>
    caps['radar.reveal'].run({} as never, caps['radar.reveal'].params(raw) as never)
  expect(await reveal({ href: 'mail:sent:t7' })).toEqual({ in: 'mail' })
  expect(calls).toEqual([
    ['ids of', 't7'],
    ['link to', 'message://%3Cb%2B1%40mail.gmail.com%3E'],
  ])
  ids = []
  await expect(reveal({ href: 'mail:t8' })).rejects.toThrow('no message in it that Mail can find')
})
