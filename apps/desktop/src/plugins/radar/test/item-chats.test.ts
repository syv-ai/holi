/**
 * The chats about one item each (docs/features/radar.md, Next up): what is
 * kept of them on this machine, which show, which are forgotten, and which
 * the folded rail points at.
 */
import { describe, expect, it } from 'vitest'
import {
  RADAR_CHAT,
  chatThatNeedsYou,
  itemChatsFrom,
  itemChatsToForget,
  shownItemChats,
} from '../shared/item-chats'

const chats = {
  a: { session: 's-a', title: 'Answer Anna' },
  b: { session: 's-b', title: 'Write the offer' },
}

describe('itemChatsFrom', () => {
  it('keeps what is well formed, per vault', () => {
    expect(itemChatsFrom({ 'o/v': chats })).toEqual({ 'o/v': chats })
  })

  it('drops what is not, whatever was stored', () => {
    expect(itemChatsFrom(null)).toEqual({})
    expect(itemChatsFrom('x')).toEqual({})
    expect(itemChatsFrom([chats])).toEqual({})
    expect(
      itemChatsFrom({
        'o/v': {
          a: chats.a,
          b: { session: 3, title: 'x' },
          c: { session: 's-c' },
          d: 'nope',
        },
        'o/w': 'nope',
      }),
    ).toEqual({ 'o/v': { a: chats.a } })
  })
})

describe('shownItemChats', () => {
  it('shows a chat whose session runs, or that this window just began', () => {
    expect(shownItemChats(chats, new Set(['s-a']), {})).toEqual(['a'])
    expect(shownItemChats(chats, new Set(), { 's-b': 'begun' })).toEqual(['b'])
  })

  it('hides one kept from an earlier run whose session is not there', () => {
    expect(shownItemChats(chats, new Set(), {})).toEqual([])
  })
})

describe('itemChatsToForget', () => {
  const open = new Set(['a', 'b'])

  it('forgets the chat of an item no longer open in Radar', () => {
    const live = new Set(['s-a', 's-b'])
    expect(itemChatsToForget(chats, { open: new Set(['b']), live, watch: {} })).toEqual(['a'])
  })

  it('keeps every chat while Radar is not loaded', () => {
    expect(itemChatsToForget(chats, { open: null, live: new Set(), watch: {} })).toEqual([])
  })

  it('forgets a chat whose session ran here and ended', () => {
    expect(
      itemChatsToForget(chats, {
        open,
        live: new Set(['s-b']),
        watch: { 's-a': 'live', 's-b': 'live' },
      }),
    ).toEqual(['a'])
  })

  it('keeps a chat just begun that the agent does not list yet', () => {
    expect(itemChatsToForget(chats, { open, live: new Set(), watch: { 's-a': 'begun' } })).toEqual(
      [],
    )
  })
})

describe('chatThatNeedsYou', () => {
  it('is the Radar chat first, then the item chats in order', () => {
    expect(chatThatNeedsYou({ state: 'needs-you' }, [{ id: 'a', state: 'needs-you' }])).toBe(
      RADAR_CHAT,
    )
    expect(
      chatThatNeedsYou({ state: 'idle' }, [
        { id: 'a', state: 'working' },
        { id: 'b', state: 'needs-you' },
        { id: 'c', state: 'needs-you' },
      ]),
    ).toBe('b')
  })

  it('is none while no chat needs the person', () => {
    expect(chatThatNeedsYou(null, [{ id: 'a' }, { id: 'b', state: 'idle' }])).toBeNull()
  })
})
