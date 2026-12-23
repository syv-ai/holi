import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { jsonFileStore, VAULT_NOT_OPEN, type CapabilityContext } from '../../../main/plugin-api'
import type { SessionSummary } from '../main/claude/listing'
import { inboxCapabilities } from '../main/inbox/capabilities'
import { createInbox } from '../main/inbox/inbox'
import { watchNeedsYou } from '../main/inbox/needs-you'
import { workLogPath } from '../main/inbox/work-log'
import {
  admit,
  BANNER_GAP_MS,
  enteredNeedsYou,
  INBOX_CAP,
  INBOX_FILE,
  parseInbox,
  REPEAT_MS,
  unreadCount,
  withEntry,
  type InboxEntry,
  type InboxFile,
} from '../main/inbox/rules'

const T0 = Date.parse('2026-10-21T09:00:00Z')
const notice = { title: 'Offer drafted', line: 'Check the prices.', path: 'tilbud/a.md' }
const entry = (at: number, extra: Partial<InboxEntry> = {}): InboxEntry => ({
  id: `e${at}`,
  at: new Date(at).toISOString(),
  ...notice,
  ...extra,
})
const file = (...entries: InboxEntry[]): InboxFile => ({ entries, seen: null })

describe('admit', () => {
  it('drops a repeat of an entry still in the inbox from the last few minutes', () => {
    expect(admit(file(entry(T0)), notice, T0 + REPEAT_MS - 1, null)).toEqual({ kind: 'repeat' })
    expect(admit(file(entry(T0)), notice, T0 + REPEAT_MS, null).kind).toBe('new')
    expect(admit(file(entry(T0)), { ...notice, line: 'Other' }, T0 + 1, null).kind).toBe('new')
    expect(admit(file(entry(T0)), { ...notice, path: undefined }, T0 + 1, null).kind).toBe('new')
  })

  it('spaces banners, so a burst lands in the inbox with one on screen', () => {
    expect(admit(file(), notice, T0, null)).toEqual({ kind: 'new', banner: true })
    expect(admit(file(), notice, T0 + BANNER_GAP_MS - 1, T0)).toEqual({
      kind: 'new',
      banner: false,
    })
    expect(admit(file(), notice, T0 + BANNER_GAP_MS, T0)).toEqual({ kind: 'new', banner: true })
  })
})

describe('the inbox file', () => {
  it('keeps the newest INBOX_CAP entries', () => {
    let f = file()
    for (let i = 0; i < INBOX_CAP + 5; i++) f = withEntry(f, entry(T0 + i))
    expect(f.entries).toHaveLength(INBOX_CAP)
    expect(f.entries[0]!.at).toBe(new Date(T0 + INBOX_CAP + 4).toISOString())
  })

  it('reads entry by entry, and caps what it reads', () => {
    const many = Array.from({ length: INBOX_CAP + 3 }, (_, i) => entry(T0 + i))
    const parsed = parseInbox({ entries: [{ title: 'no id' }, ...many], seen: 3 })
    expect(parsed.entries).toHaveLength(INBOX_CAP)
    expect(parsed.seen).toBeNull()
    expect(parseInbox('nonsense')).toEqual({ entries: [], seen: null })
  })

  it('counts what came after the person last looked', () => {
    const f = file(entry(T0 + 2), entry(T0 + 1), entry(T0))
    expect(unreadCount(f)).toBe(3)
    expect(unreadCount({ ...f, seen: new Date(T0 + 1).toISOString() })).toBe(1)
  })
})

describe('createInbox', () => {
  function harness(focused: boolean) {
    let stored = parseInbox(null)
    const banners: string[] = []
    let target: { name: string; payload: unknown } | undefined
    let clock = T0
    const inbox = createInbox({
      store: {
        read: async () => stored,
        update: async (change) => (stored = await change(stored)),
      },
      notify: (n) => {
        if (focused) return false
        banners.push(n.title)
        target = n.navigate
        return true
      },
      changed: () => {},
      now: () => new Date(clock),
    })
    return {
      inbox,
      banners,
      tick: (ms: number) => (clock += ms),
      stored: () => stored,
      target: () => target,
    }
  }

  it('raises a banner, then only inbox entries until the gap has passed', async () => {
    const h = harness(false)
    expect(await h.inbox.raise({ title: 'A', line: '' })).toBe('banner')
    h.tick(1_000)
    expect(await h.inbox.raise({ title: 'B', line: '' })).toBe('inbox')
    expect(await h.inbox.raise({ title: 'B', line: '' })).toBe('repeat')
    h.tick(BANNER_GAP_MS)
    expect(await h.inbox.raise({ title: 'C', line: '' })).toBe('banner')
    expect(h.banners).toEqual(['A', 'C'])
    expect(h.stored().entries.map((e) => e.title)).toEqual(['C', 'B', 'A'])
  })

  it('captures the exact inbox event target in its native banner', async () => {
    const h = harness(false)
    const notice = { title: 'Pi needs attention', line: 'Review it.', session: '0123abcd' }
    expect(await h.inbox.raise(notice)).toBe('banner')
    expect(h.target()).toEqual({
      name: 'inbox-open',
      payload: expect.objectContaining(notice),
    })
    expect((h.target()?.payload as InboxEntry).id).toBe(h.stored().entries[0]?.id)
  })

  it('keeps everything in the inbox while Holi has focus', async () => {
    const h = harness(true)
    expect(await h.inbox.raise({ title: 'A', line: '' })).toBe('inbox')
    h.tick(1_000)
    expect(await h.inbox.raise({ title: 'B', line: '' })).toBe('inbox')
    expect(h.banners).toEqual([])
  })
})

const session = (id: string, state: SessionSummary['state']): SessionSummary => ({
  id,
  provider: 'claude',
  name: `Session ${id}`,
  state,
})

describe('needs-you', () => {
  it('reports a session on its way into needs-you, once', () => {
    let step = enteredNeedsYou(new Set(), [session('a', 'working'), session('b', 'needs-you')])
    expect(step.entered.map((s) => s.id)).toEqual(['b'])
    step = enteredNeedsYou(step.waiting, [session('a', 'needs-you'), session('b', 'needs-you')])
    expect(step.entered.map((s) => s.id)).toEqual(['a'])
    step = enteredNeedsYou(step.waiting, [session('a', 'needs-you'), session('b', 'working')])
    expect(step.entered).toEqual([])
    step = enteredNeedsYou(step.waiting, [session('a', 'needs-you'), session('b', 'needs-you')])
    expect(step.entered.map((s) => s.id)).toEqual(['b'])
  })

  function watcher(told: string[] = [], raise: (id: string) => Promise<void> = async () => {}) {
    let listener: (s: SessionSummary[]) => void = () => {}
    const raised: string[] = []
    const state = { focused: true }
    const stop = watchNeedsYou({
      sessions: {
        onSessions: (l) => {
          listener = l
          return () => {}
        },
        watched: (id) => id === 'shown',
      },
      focused: () => state.focused,
      told: async () => told,
      raise: async (n) => {
        raised.push(n.session!)
        await raise(n.session!)
      },
    })
    return { list: (s: SessionSummary[]) => listener(s), raised, state, stop }
  }

  it('stays quiet about a session Holi shows while its window has focus', async () => {
    const w = watcher()
    w.list([session('shown', 'needs-you'), session('other', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['other']))
    w.state.focused = false
    w.list([session('shown', 'working')])
    w.list([session('shown', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['other', 'shown']))
  })

  it('revokes new listings and drains an admitted inbox write at stop', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const w = watcher([], async () => gate)
    w.state.focused = false
    w.list([session('admitted', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['admitted']))
    const stopped = w.stop()
    w.list([session('stale', 'needs-you')])
    let completed = false
    void stopped.then(() => (completed = true))
    await Promise.resolve()
    expect(completed).toBe(false)
    release()
    await stopped
    expect(w.raised).toEqual(['admitted'])
  })

  it('reports an admitted notification write failure from stop', async () => {
    const failure = new Error('inbox write failed')
    const w = watcher([], async () => {
      throw failure
    })
    w.state.focused = false
    w.list([session('failed', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['failed']))
    await expect(w.stop()).rejects.toMatchObject({
      message: 'Could not finish needs-you notifications.',
      errors: [failure],
    })
    await expect(w.stop()).rejects.toMatchObject({ errors: [failure] })
  })

  it('does not tell again, after a restart, about a session the inbox already holds', async () => {
    const w = watcher(['old'])
    w.state.focused = false
    w.list([session('old', 'needs-you'), session('new', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['new']))
    w.list([session('old', 'working')])
    w.list([session('old', 'needs-you')])
    await vi.waitFor(() => expect(w.raised).toEqual(['new', 'old']))
  })
})

describe('holi agent notify', () => {
  const NOW = new Date(T0)

  async function notify(raw: Record<string, unknown>, live: boolean, opensNothing?: string) {
    const root = await mkdtemp(join(tmpdir(), 'holi-inbox-'))
    const raised: unknown[] = []
    const caps = inboxCapabilities({
      inbox: {
        raise: async (n) => (raised.push(n), 'inbox'),
        view: async () => ({ entries: [], unread: 0 }),
        dismiss: async () => ({ entries: [], unread: 0 }),
        seen: async () => ({ entries: [], unread: 0 }),
      },
      liveRemote: () => (live ? 'syv-ai/notes' : null),
      ...(opensNothing === undefined ? {} : { opensNothing: (id: string) => id === opensNothing }),
      now: () => NOW,
    })
    const ctx = {
      remote: 'syv-ai/notes',
      root,
      core: { syncState: () => (live ? {} : null) },
    } as unknown as CapabilityContext
    const cap = caps['agent.notify']
    try {
      const result = await cap.run(ctx, cap.params(raw))
      const log = await readFile(join(root, workLogPath(NOW)), 'utf8').catch(() => '')
      return { result, raised, log }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  it('records no session for a run that has no terminal to open', async () => {
    const notice = { title: 'T', line: 'L', session: '0a1b2c3d' }
    expect((await notify(notice, true, '0a1b2c3d')).raised).toEqual([{ title: 'T', line: 'L' }])
    expect((await notify(notice, true, 'ffff0000')).raised).toEqual([notice])
  })

  it('accepts every generated Holi session id and keeps the target through persistence and click', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-inbox-'))
    const store = jsonFileStore(join(root, INBOX_FILE), parseInbox)
    const clicked: InboxEntry[] = []
    const callbacks: Array<(() => void) | undefined> = []
    let clock = T0
    const inbox = createInbox({
      store,
      notify: (n) => {
        callbacks.push(
          n.navigate === undefined
            ? undefined
            : () => clicked.push(n.navigate!.payload as InboxEntry),
        )
        return true
      },
      changed: () => {},
      now: () => new Date(clock),
    })
    const caps = inboxCapabilities({
      inbox,
      liveRemote: () => 'syv-ai/notes',
      now: () => new Date(clock),
    })
    const ctx = {
      remote: 'syv-ai/notes',
      root,
      core: { syncState: () => ({}) },
    } as unknown as CapabilityContext
    const targets = ['0a1b2c3d', 'p0a1b2c3d4e5f', 'j0a1b2c3d4e5f']

    try {
      expect(caps['agent.notify'].cli?.job).toBe('session')
      for (const [index, session] of targets.entries()) {
        const notice = { title: 'T', line: 'L', session }
        const cap = caps['agent.notify']
        await cap.run(ctx, cap.params(notice))
        expect(callbacks[index]).toBeTypeOf('function')
        callbacks[index]?.()
        expect(clicked[index]).toMatchObject(notice)
        clock += BANNER_GAP_MS
      }
      expect(
        (
          await createInbox({
            store: jsonFileStore(join(root, INBOX_FILE), parseInbox),
            notify: () => false,
            changed: () => {},
          }).view()
        ).entries.map(({ session }) => session),
      ).toEqual([...targets].reverse())
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    '--help',
    '01234567-89ab-cdef-0123-456789abcdef',
    'p0a1b2c3d4e5',
    'p0a1b2c3d4e5ff',
    'q0a1b2c3d4e5f',
    'P0a1b2c3d4e5f',
    '0A1B2C3D',
    '0a1b2c3d\n',
    'p0a1b2c3d4e5f\n',
    'j0a1b2c3d4e5f\r\n',
    ' 0a1b2c3d',
    '0a1b2c3d --help',
    'p'.repeat(1_000),
    12345678,
    {},
  ])('rejects a malformed session target %j', async (session) => {
    await expect(notify({ title: 'T', line: 'L', session }, true)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it.each([undefined, null, ''])('keeps an omitted optional session target %j', async (session) => {
    const ok = await notify({ title: 'T', line: 'L', session }, true)
    expect(ok.raised).toEqual([{ title: 'T', line: 'L' }])
  })

  it('opens only a path a person may be shown: no machine state, no secret file', async () => {
    for (const path of ['.holi/state/bridge.local.json', '.HOLI/State/x.json', 'deploy/.env']) {
      await expect(notify({ title: 'T', line: 'L', path }, true)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    const ok = await notify({ title: 'T', line: 'L', path: './notes/a.md' }, true)
    expect(ok.raised).toEqual([{ title: 'T', line: 'L', path: 'notes/a.md' }])
  })

  it('refuses, raising nothing, when Holi does not have the vault open', async () => {
    await expect(
      notify({ title: 'Offer drafted', line: 'Check it.' }, false),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE', message: VAULT_NOT_OPEN })
  })
})
