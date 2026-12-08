/**
 * Whom a chase is written to: the words of who it waits on, the address the
 * person's mail answers to them with, and the search that finds it.
 */
import { describe, expect, it } from 'vitest'
import { contactFinder } from '../main/contact'
import { bestContact, chaseWho, whoWords, type Seen } from '../shared/contact'

const seen = (email: string, n: number, name = '', last = '2026-11-20T10:00:00Z'): Seen => ({
  name,
  email,
  n,
  last,
})

describe('who a chase waits on', () => {
  it('searches names and places, never roles', () => {
    expect(whoWords('the Syddjurs admin')).toEqual(['syddjurs'])
    expect(whoWords('Adam Bak')).toEqual(['adam', 'bak'])
    expect(whoWords('the agent')).toEqual([])
  })

  it('is a follow-up or waiting item with a who, never mail, which opens its thread', () => {
    const chase = {
      kind: 'follow-up' as const,
      who: 'the Syddjurs admin',
      source: 'chats' as const,
    }
    expect(chaseWho(chase)).toBe('the Syddjurs admin')
    expect(chaseWho({ ...chase, source: 'mail' })).toBeNull()
    expect(chaseWho({ ...chase, who: 'the agent' })).toBeNull()
    expect(chaseWho({ ...chase, who: 'GitHub CI' })).toBeNull()
    expect(chaseWho({ ...chase, who: 'repo admin' })).toBeNull()
    expect(chaseWho({ ...chase, kind: 'task' })).toBeNull()
    expect(chaseWho({ ...chase, kind: 'task', stance: 'waiting' })).toBe('the Syddjurs admin')
  })
})

describe('the address it answers to', () => {
  it('takes the one matching most words, then the one mailed most, never a machine', () => {
    const all = [
      seen('noreply@syddjurs.dk', 9),
      seen('it@syddjurs.dk', 1),
      seen('chris@syddjurs.dk', 4, 'Chris Holm'),
      seen('me@syv.ai', 20, 'Me'),
    ]
    expect(bestContact(['syddjurs'], all)?.email).toBe('chris@syddjurs.dk')
    expect(
      bestContact(['adam', 'bak'], [seen('adam@other.dk', 9), seen('ab@x.dk', 1, 'Adam Bak')]),
    ).toMatchObject({ email: 'ab@x.dk' })
    expect(bestContact(['syddjurs'], [seen('me@syv.ai', 20)])).toBeNull()
  })

  it('is found in the threads to or from the words, with the address book beside them', async () => {
    const calls: [string, unknown][] = []
    const find = contactFinder(async (name, params) => {
      calls.push([name, params])
      if (name === 'google.search') return { threads: [{ id: 't1' }] }
      if (name === 'google.thread') {
        return {
          messages: [
            {
              from: { name: 'Me', email: 'me@syv.ai' },
              to: [{ name: '', email: 'chris@syddjurs.dk' }],
              date: '2026-11-25T10:00:00Z',
            },
            {
              from: { name: 'Chris Holm', email: 'Chris@Syddjurs.dk' },
              to: [{ name: 'Me', email: 'me@syv.ai' }],
              date: '2026-11-26T10:00:00Z',
            },
          ],
        }
      }
      if (name === 'google.contacts') throw new Error('no address book')
      throw new Error(name)
    })
    expect(await find('the Syddjurs admin')).toEqual({
      name: 'Chris Holm',
      email: 'chris@syddjurs.dk',
      n: 2,
      last: '2026-11-26T10:00:00Z',
    })
    expect(calls[0]).toEqual([
      'google.search',
      { query: '{to:syddjurs from:syddjurs cc:syddjurs}' },
    ])
    expect(await find('the agent')).toBeNull()
  })
})
