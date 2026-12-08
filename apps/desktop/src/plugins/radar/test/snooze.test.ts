import { describe, expect, it } from 'vitest'
import { applyOverride } from '../shared/merge'
import { rank, viewItems, withWakes } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal, type WaitFor } from '../shared/signal'
import { snoozeUntil } from '../shared/snooze'

// A Tuesday, 10:00 local.
const NOW = new Date(2026, 11, 1, 10, 0).getTime()
const local = (iso: string | null) => (iso === null ? null : new Date(iso))

describe('snoozeUntil', () => {
  it('reads spans', () => {
    expect(snoozeUntil('3h', NOW)).toBe(new Date(NOW + 3 * 3_600_000).toISOString())
    expect(snoozeUntil('2d', NOW)).toBe(new Date(NOW + 2 * 86_400_000).toISOString())
  })

  it('wakes a named day at eight', () => {
    const t = local(snoozeUntil('tomorrow', NOW))!
    expect([t.getDate(), t.getHours()]).toEqual([2, 8])
    const mon = local(snoozeUntil('monday', NOW))!
    expect([mon.getDay(), mon.getDate()]).toEqual([1, 7])
    // Today's own weekday is next week's.
    expect(local(snoozeUntil('tue', NOW))!.getDate()).toBe(8)
    expect(local(snoozeUntil('next-week', NOW))!.getDate()).toBe(7)
    expect(local(snoozeUntil('2026-12-24', NOW))!.getHours()).toBe(8)
  })

  it('refuses what is not later', () => {
    expect(snoozeUntil('2026-11-01', NOW)).toBeNull()
    expect(snoozeUntil('soon', NOW)).toBeNull()
    expect(snoozeUntil('0h', NOW)).toBeNull()
  })
})

describe('a snooze until something happens', () => {
  const T0 = Date.parse('2026-12-01T10:00:00Z')
  const HOUR = 3_600_000
  const sig = (over: Partial<Signal> & Pick<Signal, 'id'>): Signal => ({
    source: 'tasks',
    kind: 'task',
    title: over.id,
    at: new Date(T0 - HOUR).toISOString(),
    version: 'v1',
    ...over,
  })
  const withSignals = (signals: Signal[]): RadarState => {
    const bySource: RadarState['signals'] = {}
    for (const s of signals) (bySource[s.source] ??= []).push(s)
    return { ...EMPTY_STATE, signals: bySource }
  }
  const offer = sig({ id: 'offer', title: 'Send the offer', blocking: true, who: 'Simon' })
  const contract = sig({ id: 'contract', title: 'Get the contract signed' })
  const waitOn = (s: RadarState, on: WaitFor) => applyOverride(s, 'offer', { kind: 'wait', on }, T0)

  it('leaves the queue and waits, saying on what and since when', () => {
    const view = rank(waitOn(withSignals([offer, contract]), { item: 'contract' }), T0 + HOUR)
    expect([...view.now, ...view.next].map((i) => i.id)).toEqual(['contract'])
    expect(view.waiting.map((i) => [i.id, i.waitingOn])).toEqual([
      [
        'offer',
        { reason: 'Until “Get the contract signed” closes', since: new Date(T0).toISOString() },
      ],
    ])
    expect(view.snoozed).toBe(0)
  })

  it('wakes when the item it waits for closes, saying so', () => {
    let s = waitOn(withSignals([offer, contract]), { item: 'contract' })
    s = applyOverride(
      s,
      'contract',
      { kind: 'done', version: 'v1', title: 'Get the contract signed', source: 'tasks' },
      T0 + HOUR,
    )
    const view = rank(s, T0 + 2 * HOUR)
    expect(view.now.map((i) => [i.id, i.released])).toEqual([
      ['offer', { at: new Date(T0 + HOUR).toISOString(), by: 'Get the contract signed' }],
    ])
    expect(view.waiting).toEqual([])
  })

  it('wakes when the person it waits for writes after the snooze, not before', () => {
    const before = sig({ id: 'mail:a', source: 'mail', kind: 'pull-request', who: 'Simon Hansen' })
    const s = waitOn(withSignals([offer, before]), { person: 'simon' })
    expect(rank(s, T0 + HOUR).waiting.map((i) => i.waitingOn?.reason)).toEqual([
      'Until simon writes',
    ])
    const wrote = sig({
      id: 'mail:b',
      source: 'mail',
      kind: 'pull-request',
      who: 'Simon Hansen',
      at: new Date(T0 + HOUR).toISOString(),
    })
    const woke = rank({ ...s, signals: { ...s.signals, mail: [before, wrote] } }, T0 + 2 * HOUR)
    expect(woke.waiting).toEqual([])
    expect(viewItems(woke).find((i) => i.id === 'offer')?.released?.by).toBe('simon wrote')
  })

  it('does not take a meeting or a mail I sent the person for the person writing', () => {
    const s = waitOn(withSignals([offer]), { person: 'simon' })
    const later = new Date(T0 + HOUR).toISOString()
    const invite = sig({
      id: 'calendar:m',
      source: 'calendar',
      kind: 'invite',
      who: 'Simon',
      at: later,
    })
    const sent = sig({
      id: 'mail:sent:t',
      source: 'mail',
      kind: 'follow-up',
      who: 'Simon',
      at: later,
    })
    const view = rank(
      { ...s, signals: { ...s.signals, calendar: [invite], mail: [sent] } },
      T0 + 2 * HOUR,
    )
    expect(view.waiting.map((i) => i.id)).toEqual(['offer'])
  })

  it('stays awake once woken, when what woke it goes again', () => {
    const s = waitOn(withSignals([offer]), { person: 'simon' })
    const wrote = sig({
      id: 'mail:b',
      source: 'mail',
      kind: 'message',
      who: 'Simon',
      at: new Date(T0 + HOUR).toISOString(),
    })
    const heard = withWakes({ ...s, signals: { ...s.signals, mail: [wrote] } }, T0 + 2 * HOUR)
    expect(heard.overrides['offer']?.woke).toEqual({
      at: new Date(T0 + HOUR).toISOString(),
      by: 'simon wrote',
    })
    // The mail is read and archived: no longer reported.
    const gone = { ...heard, signals: { ...heard.signals, mail: [] } }
    expect(withWakes(gone, T0 + 3 * HOUR)).toBe(gone)
    expect(rank(gone, T0 + 3 * HOUR).waiting).toEqual([])
    // A new wait starts over.
    const again = waitOn(gone, { person: 'anna' })
    expect(again.overrides['offer']?.woke).toBeUndefined()
    expect(rank(again, T0 + 3 * HOUR).waiting.map((i) => i.id)).toEqual(['offer'])
  })

  it('wakes when the item it waits for closes with its Dash task’s conversation on it', () => {
    const reply = sig({ id: 'mail:t1', source: 'mail', kind: 'follow-up', title: 'Reply' })
    const task = sig({ id: 'dash:d1', source: 'dash', kind: 'dash-task', branch: 'feat' })
    const talk = sig({
      id: 'chats:c1',
      source: 'chats',
      kind: 'conversation',
      branch: 'feat',
      version: 'c1',
    })
    let s: RadarState = {
      ...withSignals([offer, reply, task, talk]),
      dashLinks: { 'mail:t1': { task: 'd1', at: new Date(T0 - HOUR).toISOString() } },
    }
    s = waitOn(s, { item: 'mail:t1' })
    // Done as the person sees it: the version the conversation is part of.
    const shown = viewItems(rank(s, T0)).find((i) => i.id === 'mail:t1')!
    expect(shown.version).toBe('v1|c1')
    s = applyOverride(
      s,
      'mail:t1',
      { kind: 'done', version: shown.version, title: 'Reply', source: 'mail' },
      T0 + HOUR,
    )
    const view = rank(s, T0 + 2 * HOUR)
    expect(view.waiting).toEqual([])
    expect(viewItems(view).find((i) => i.id === 'offer')?.released?.by).toBe('Reply')
  })

  it('waits on an event until the person wakes it', () => {
    const s = waitOn(withSignals([offer]), { event: 'we have a signed contract' })
    expect(rank(s, T0 + 100 * HOUR).waiting.map((i) => i.reason)).toEqual([
      'Until we have a signed contract',
    ])
    const woke = rank(applyOverride(s, 'offer', { kind: 'wake' }, T0 + HOUR), T0 + 2 * HOUR)
    expect(woke.now.map((i) => i.id)).toEqual(['offer'])
  })

  it('replaces a snooze of a time, and is replaced by one', () => {
    const timed = applyOverride(
      withSignals([offer]),
      'offer',
      { kind: 'snooze', until: new Date(T0 + 5 * HOUR).toISOString() },
      T0,
    )
    const waiting = waitOn(timed, { event: 'the board meets' })
    expect(waiting.overrides['offer']).toEqual({
      waitFor: { event: 'the board meets' },
      at: new Date(T0).toISOString(),
    })
    const again = applyOverride(
      waiting,
      'offer',
      { kind: 'snooze', until: new Date(T0 + 5 * HOUR).toISOString() },
      T0,
    )
    expect(again.overrides['offer']?.waitFor).toBeUndefined()
    expect(rank(again, T0 + HOUR).snoozed).toBe(1)
  })
})
