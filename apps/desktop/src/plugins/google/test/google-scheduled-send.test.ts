import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GoogleApiError, GoogleWriteUncertainError } from '../main/api'
import type { DraftBody } from '../main/gmail'
import {
  createScheduledSends,
  draftFingerprint,
  ScheduledSendNotDispatched,
  SEND_GRACE_MS,
  UNCONFIRMED_SETTLE_MS,
} from '../main/scheduled-send'
import { localInstant } from '../shared/scheduled-send'

type ScheduledMailbox = NonNullable<
  Awaited<ReturnType<Parameters<typeof createScheduledSends>[0]['mailbox']>>
>

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const VAULT = 'ada/notes'
const ACCOUNT = 'connection-1'
const MINUTE = 60_000
const START = Date.UTC(2026, 11, 21, 9, 0)
const AT = START + 60 * MINUTE
const LATE = SEND_GRACE_MS + MINUTE

const refusal = (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error as { code?: string }).code ?? 'not a refusal',
  )

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 25))

const draft = (patch: Partial<DraftBody> = {}): DraftBody => ({
  draftId: 'r1',
  threadId: null,
  from: null,
  replyTo: null,
  to: [{ name: 'Ada Holm', email: 'ada@syv.ai' }],
  cc: [],
  bcc: [],
  subject: 'Plan',
  markdown: 'See you there.',
  html: '<p>See you there.</p>',
  text: 'See you there.',
  foreign: false,
  attachments: [],
  ...patch,
})

async function rig() {
  const userData = await mkdtemp(join(tmpdir(), 'holi-scheduled-send-'))
  roots.push(userData)
  const world = {
    now: START,
    connected: true,
    current: true,
    bindingId: 'binding-1',
    executionEnabled: true,
    drafts: new Map<string, DraftBody>([['r1', draft()]]),
    sent: [] as string[],
    reads: [] as string[],
    signals: 0,
    logged: [] as string[],
    lost: 0,
    sendFails: null as unknown,
    beforeAnswer: null as (() => void) | null,
    dispatched: null as (() => void) | null,
    sendWaits: null as Promise<void> | null,
    readFails: null as unknown,
    neverAnswers: null as 'read' | 'token' | null,
    waits: null as (() => void) | null,
    afterRead: null as (() => Promise<unknown>) | null,
    beforeDispatch: null as (() => Promise<unknown>) | null,
    onClock: null as (() => void) | null,
  }
  const untilStopped = (signal?: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      world.waits?.()
    })
  const mailbox: ScheduledMailbox = {
    isCurrent: () => world.current,
    readDraft: async (id, signal) => {
      world.reads.push(id)
      if (world.neverAnswers === 'read') await untilStopped(signal)
      if (world.readFails !== null) throw world.readFails
      const found = world.drafts.get(id)
      if (!found) throw new GoogleApiError('not-found', 404, 'Requested entity was not found.')
      await world.afterRead?.()
      return found
    },
    sendDraft: async (id, ready, signal, dispatched) => {
      if (world.neverAnswers === 'token') {
        await untilStopped(signal).catch(() => {
          throw new ScheduledSendNotDispatched('Holi could not reach Google.')
        })
      }
      await world.beforeDispatch?.()
      await ready()
      if (signal?.aborted) throw new ScheduledSendNotDispatched('Stopped before dispatch')
      dispatched?.()
      world.beforeAnswer?.()
      if (world.sendFails !== null) throw world.sendFails
      world.dispatched?.()
      await world.sendWaits
      world.sent.push(id)
      world.drafts.delete(id)
    },
  }
  const open = () => {
    const opened = createScheduledSends({
      userData,
      mailbox: async (remote, connectionId) =>
        world.connected && remote === VAULT && connectionId === ACCOUNT ? mailbox : null,
      bindingId: async () => world.bindingId,
      assertExecution: async (_remote, _account, bindingId) => {
        if (!world.executionEnabled || bindingId !== world.bindingId)
          throw new Error('mail binding unavailable')
      },
      now: () => {
        world.onClock?.()
        return world.now
      },
      zone: () => 'Europe/Copenhagen',
      log: (message) => world.logged.push(message),
    })
    opened.onHeld(() => world.signals++)
    opened.onLost(() => world.lost++)
    return opened
  }
  const sends = open()
  const schedule = (draftId = 'r1') =>
    sends.schedule(VAULT, { connectionId: ACCOUNT, draftId, origin: 'ui', sendAt: AT })
  const only = async (from = sends) => (await from.list(VAULT))[0]
  const announced = async (from = sends) =>
    (await from.announceHeld(VAULT)).map((entry) => entry.hold)
  const file = join(userData, 'google-scheduled-sends.json')
  return { world, sends, open, schedule, only, announced, file, userData }
}

describe('scheduled sends', () => {
  it('serializes concurrent recovery of one unreadable schedule', async () => {
    const { sends, open, file } = await rig()
    await writeFile(file, '{')
    const other = open()

    const results = await Promise.all([sends.list(VAULT), other.list(VAULT)])

    expect(results).toEqual([[], []])
    expect(
      (await readdir(dirname(file))).filter((name) => name.includes('.unreadable-')),
    ).toHaveLength(1)
  })

  it('does not send a scheduled draft after its approved binding is revoked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.executionEnabled = false
    world.now = AT

    await sends.runDue(VAULT)

    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('held')
  })

  it('does not send a scheduled draft through a replacement binding', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.bindingId = 'binding-2'
    world.now = AT

    await sends.runDue(VAULT)

    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('held')
  })

  it('sends an approved draft once its time comes, and not before', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()

    world.now = AT - MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('scheduled')

    world.now = AT + 10_000
    await sends.runDue(VAULT)
    await sends.runDue(VAULT)
    expect(world.sent).toEqual(['r1'])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('recovers a stopped token wait as missed when shutdown cannot write the schedule', async () => {
    const { world, sends, schedule, only, open, file } = await rig()
    await schedule()
    world.now = AT
    world.neverAnswers = 'token'
    const waiting = new Promise<void>((resolve) => (world.waits = resolve))
    const stop = new AbortController()
    const tick = sends.runDue(VAULT, stop.signal)
    await waiting

    await chmod(dirname(file), 0o555)
    try {
      stop.abort()
      await tick
    } finally {
      await chmod(dirname(file), 0o755)
    }
    world.neverAnswers = null
    world.now = AT + LATE
    const recovered = open()
    await recovered.recoverMissed(VAULT)

    await recovered.runDue(VAULT)
    expect(await only(recovered)).toMatchObject({ state: 'held', hold: 'missed' })
    expect(world.sent).toEqual([])
  })

  it('holds a missed time instead of sending late, until the person sends it', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()

    world.now = AT + LATE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await announced()).toEqual(['missed'])

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])

    expect(await sends.sendNow(VAULT, (await only())!.id)).toEqual({ outcome: 'sent' })
    expect(world.sent).toEqual(['r1'])
  })

  it('does not send on a pending clock read or rerun when recovery starts', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    await Promise.all([sends.runDue(VAULT), sends.runDue(VAULT), sends.recoverMissed(VAULT)])
    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ hold: 'missed' })
  })

  it('fences a token-waiting delivery when recovery begins', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    let release!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    world.beforeDispatch = () => waiting

    const tick = sends.runDue(VAULT)
    await settled()
    const recovery = sends.recoverMissed(VAULT)
    release()
    await Promise.all([tick, recovery])

    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ state: 'held', hold: 'missed' })
  })

  it('holds any scheduled time already passed during explicit startup recovery', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()

    world.now = AT + 1_000
    await sends.recoverMissed(VAULT)

    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ state: 'held', hold: 'missed' })
    expect(await announced()).toEqual(['missed'])
  })

  it('holds a time that passed while Holi was not running', async () => {
    const { world, open, schedule, only } = await rig()
    await schedule()

    world.now = AT + 24 * 60 * MINUTE
    const restarted = open()
    await restarted.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only(restarted))?.hold).toBe('missed')
  })

  it('does not send a draft that changed after it was approved', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.drafts.set(
      'r1',
      draft({ to: [{ name: '', email: 'ada@syv.ai' }], bcc: [{ name: '', email: 'eve@syv.ai' }] }),
    )

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('draft-changed')

    expect(await sends.sendNow(VAULT, (await only())!.id)).toEqual({
      outcome: 'held',
      hold: 'draft-changed',
    })
    expect(world.sent).toEqual([])
  })

  it('does not send a draft whose body, sender or attachment changed', async () => {
    const attached = { filename: 'a.txt', mimeType: 'text/plain', data: 'aGk' }
    for (const patch of [
      { text: 'See you elsewhere.', html: '<p>See you elsewhere.</p>' },
      { attachments: [{ filename: 'a.txt', mimeType: 'text/plain', data: 'aGV5' }] },
      { attachments: [{ ...attached, disposition: 'inline' as const, contentId: 'logo' }] },
      { from: 'Ada Holm <ada.alias@syv.ai>' },
      { replyTo: 'eve@syv.ai' },
    ]) {
      const { world, sends, schedule, only } = await rig()
      world.drafts.set('r1', draft({ attachments: [attached] }))
      await schedule()
      world.drafts.set('r1', draft({ attachments: [attached], ...patch }))
      world.now = AT
      await sends.runDue(VAULT)
      expect(world.sent).toEqual([])
      expect((await only())?.hold).toBe('draft-changed')
    }
  })

  it('holds a draft that is no longer in Gmail', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.drafts.delete('r1')

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('draft-gone')
  })

  it('keeps waiting while Gmail cannot be read, then holds the time as missed', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.readFails = new TypeError('fetch failed')

    world.now = AT + 10_000
    await sends.runDue(VAULT)
    expect((await only())?.hold).toBe('refused')

    world.now = AT + LATE
    world.readFails = null
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('refused')
  })

  it('never sends again after a send whose outcome is unknown', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.sendFails = new GoogleWriteUncertainError(new TypeError('socket closed'))

    world.now = AT
    await sends.runDue(VAULT)
    expect((await only())?.hold).toBe('unconfirmed')

    world.sendFails = null
    world.now = AT + MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('unconfirmed')
  })

  it('holds a send that a crash interrupted rather than sending it again', async () => {
    const { world, sends, open, schedule, only, announced } = await rig()
    await schedule()
    world.now = AT
    const dispatched = new Promise<void>((resolve) => (world.dispatched = resolve))
    world.sendWaits = new Promise<void>(() => {})
    void sends.runDue(VAULT)
    await dispatched
    expect((await only())?.state).toBe('sending')

    world.sendWaits = null
    const restarted = open()
    world.now = AT + MINUTE
    await restarted.runDue(VAULT)
    expect(await announced(restarted)).toEqual(['unconfirmed'])
    await restarted.runDue(VAULT)
    expect(world.sent).toEqual([])
  })

  it.each(['account', 'send', 'discard'] as const)(
    'orders %s after an in-progress schedule save',
    async (how) => {
      const { world, sends, schedule, open, only } = await rig()
      let action!: Promise<void>
      world.onClock = () => {
        world.onClock = null
        queueMicrotask(() => {
          action =
            how === 'account'
              ? sends.holdConnection(ACCOUNT)
              : sends.leaving(ACCOUNT, 'r1', how, async () => {})
        })
      }
      await schedule()
      await action
      const restarted = open()
      if (how === 'account')
        expect(await only(restarted)).toMatchObject({ hold: 'account-changed' })
      else expect(await restarted.list(VAULT)).toEqual([])
      world.now = AT
      await restarted.runDue(VAULT)
      expect(world.sent).toEqual([])
    },
  )

  it.each(['schedule', 'reschedule'])(
    'rejects a stale %s approval after an account change during verification',
    async (how) => {
      const { world, sends, schedule, only } = await rig()
      const entry = how === 'reschedule' ? await schedule() : null
      if (entry) await sends.holdConnection(ACCOUNT)
      world.afterRead = () => sends.holdConnection(ACCOUNT)
      const approval = entry ? sends.reschedule(VAULT, entry.id, AT + MINUTE) : schedule()
      await expect(approval).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      if (entry) expect(await only()).toMatchObject({ hold: 'account-changed' })
      else expect(await only()).toBeUndefined()
    },
  )

  it.each(['clock', 'now'])('lets a reconnected account send again via %s', async (how) => {
    const { world, sends, schedule } = await rig()
    const entry = await schedule()
    await sends.holdConnection(ACCOUNT)
    if (how === 'now') await sends.sendNow(VAULT, entry.id)
    else {
      await sends.reschedule(VAULT, entry.id, AT + MINUTE)
      world.now = AT + MINUTE
      await sends.runDue(VAULT)
    }
    expect(world.sent).toEqual(['r1'])
  })

  it('retries an account hold after the schedule becomes readable again', async () => {
    const { world, sends, schedule, file, only } = await rig()
    const entry = await schedule()
    const saved = await readFile(file, 'utf8')
    await writeFile(file, '{"version":2}')
    expect(await refusal(sends.holdConnection(ACCOUNT))).toBe('UNAVAILABLE')
    await writeFile(file, saved)
    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ hold: 'account-changed' })
    await sends.sendNow(VAULT, entry.id)
    expect(world.sent).toEqual(['r1'])
  })

  it('does not restore an automatic send after an account change during discard', async () => {
    const { world, sends, schedule, open, only } = await rig()
    await schedule()
    await expect(
      sends.leaving(ACCOUNT, 'r1', 'discard', async () => {
        await sends.holdConnection(ACCOUNT)
        throw new Error('discard failed')
      }),
    ).rejects.toThrow('discard failed')
    expect(world.signals).toBe(1)
    expect(await only(open())).toMatchObject({ hold: 'account-changed' })
  })

  it('holds a claim that outlives the account change', async () => {
    const { world, sends, schedule, open, only } = await rig()
    await schedule()
    world.beforeDispatch = () => sends.holdConnection(ACCOUNT)
    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await only(open())).toMatchObject({ hold: 'account-changed' })
  })

  it('does not create a file to acknowledge an empty inbox of holds', async () => {
    const { sends, userData } = await rig()
    expect(await sends.announceHeld(VAULT)).toEqual([])
    expect(await readdir(userData)).toEqual([])
  })

  it('recovers missed sends before resuming the clock after a failed startup', async () => {
    const { world, sends, schedule, file, only } = await rig()
    await schedule()
    const saved = await readFile(file, 'utf8')
    await writeFile(file, '{"version":2}')
    world.now = AT
    await sends.recoverMissed(VAULT)
    await writeFile(file, saved)
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ hold: 'missed' })
  })

  it('holds everything scheduled on an account once that account changes', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()

    await sends.holdConnection(ACCOUNT)
    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('account-changed')
  })

  it('restores a scheduled send when the clock moves back before dispatch', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    world.beforeDispatch = async () => {
      world.now = AT - MINUTE
    }

    await sends.runDue(VAULT)

    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('scheduled')
  })

  it('keeps an uncertain outcome held when the draft changed before recovery', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    world.sendFails = new GoogleWriteUncertainError(new TypeError('socket closed'))
    await sends.runDue(VAULT)
    world.sendFails = null
    world.drafts.set('r1', draft({ text: 'edited after the uncertain send' }))
    world.now = AT + UNCONFIRMED_SETTLE_MS

    await sends.sendNow(VAULT, (await only())!.id)

    expect((await only())?.hold).toBe('unconfirmed')
    expect(world.sent).toEqual([])
  })

  it('holds a due send when its account is no longer connected to the vault', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.connected = false

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('account-changed')
    expect(await refusal(sends.sendNow(VAULT, (await only())!.id))).toBe('UNAVAILABLE')
  })

  it('keeps one vault from seeing or sending another vault’s schedule', async () => {
    const { world, sends, schedule } = await rig()
    await schedule()

    world.now = AT
    await sends.runDue('ada/other')
    expect(world.sent).toEqual([])
    expect(await sends.list('ada/other')).toEqual([])
    const [entry] = await sends.list(VAULT)
    await expect(sends.sendNow('ada/other', entry!.id)).rejects.toThrow()
    await sends.cancel('ada/other', entry!.id, 'person')
    expect(await sends.list(VAULT)).toHaveLength(1)
  })

  it('does not send a cancelled schedule, and a reschedule moves the time', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    expect(await sends.reschedule(VAULT, (await only())!.id, AT + 60 * MINUTE)).toEqual({
      outcome: 'scheduled',
    })

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])

    await sends.cancel(VAULT, (await only())!.id, 'person')
    world.now = AT + 60 * MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(world.drafts.has('r1')).toBe(true)
  })

  it('does not send a schedule cancelled while its draft was being checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    const { id } = (await only())!
    world.afterRead = () => sends.cancel(VAULT, id, 'person')

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('rejects an agent schedule when the draft changed after review', async () => {
    const { world, sends } = await rig()
    const fingerprint = draftFingerprint(draft())
    world.drafts.set('r1', draft({ text: 'changed after review' }))

    await expect(
      sends.schedule(VAULT, {
        connectionId: ACCOUNT,
        draftId: 'r1',
        origin: 'agent',
        confirmed: {
          at: '2026-12-22T08:00',
          zone: 'Europe/Copenhagen',
          to: ['ada@syv.ai'],
          cc: [],
          bcc: [],
          replace: false,
          expectedFingerprint: fingerprint,
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('schedules for the agent only what the command line showed', async () => {
    const { sends, only } = await rig()
    const agent = (confirmed: { at: string; zone: string; to: string[]; bcc?: string[] }) =>
      sends.schedule(VAULT, {
        connectionId: ACCOUNT,
        draftId: 'r1',
        origin: 'agent',
        confirmed: { cc: [], bcc: [], replace: false, ...confirmed },
      })

    expect(
      await refusal(
        agent({ at: '2026-12-22T08:00', zone: 'Europe/Copenhagen', to: ['eve@syv.ai'] }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await refusal(
        agent({ at: '2026-12-22T08:00', zone: 'America/New_York', to: ['ada@syv.ai'] }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await refusal(
        agent({ at: '2026-12-21T08:00', zone: 'Europe/Copenhagen', to: ['ada@syv.ai'] }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await refusal(
        agent({ at: '2027-03-28T02:30', zone: 'Europe/Copenhagen', to: ['ada@syv.ai'] }),
      ),
    ).toBe('BAD_REQUEST')
    expect(
      await refusal(
        agent({ at: '2027-10-31T02:30', zone: 'Europe/Copenhagen', to: ['ada@syv.ai'] }),
      ),
    ).toBe('BAD_REQUEST')
    expect(await sends.list(VAULT)).toEqual([])

    await agent({ at: '2026-12-22T08:00', zone: 'Europe/Copenhagen', to: ['Ada@syv.ai'] })
    expect((await only())?.sendAt).toBe(Date.UTC(2026, 11, 22, 7, 0))
  })

  it('does not schedule for the agent a draft with a hidden recipient the command left out', async () => {
    const { world, sends } = await rig()
    world.drafts.set('r1', draft({ bcc: [{ name: '', email: 'eve@syv.ai' }] }))
    const agent = (bcc: string[]) =>
      sends.schedule(VAULT, {
        connectionId: ACCOUNT,
        draftId: 'r1',
        origin: 'agent',
        confirmed: {
          at: '2026-12-22T08:00',
          zone: 'Europe/Copenhagen',
          to: ['ada@syv.ai'],
          cc: [],
          bcc,
          replace: false,
        },
      })

    expect(await refusal(agent([]))).toBe('BAD_REQUEST')
    expect(await sends.list(VAULT)).toEqual([])
    await agent(['eve@syv.ai'])
    expect(await sends.list(VAULT)).toHaveLength(1)
  })

  it('makes the agent say so when it replaces a time a draft already has', async () => {
    const { sends, schedule, only } = await rig()
    const agent = (replace: boolean) =>
      sends.schedule(VAULT, {
        connectionId: ACCOUNT,
        draftId: 'r1',
        origin: 'agent',
        confirmed: {
          at: '2026-12-22T08:00',
          zone: 'Europe/Copenhagen',
          to: ['ada@syv.ai'],
          cc: [],
          bcc: [],
          replace,
        },
      })

    expect(await refusal(agent(true))).toBe('CONFLICT')
    await schedule()
    expect(await refusal(agent(false))).toBe('CONFLICT')
    expect((await only())?.sendAt).toBe(AT)
    await agent(true)
    expect((await only())?.sendAt).toBe(Date.UTC(2026, 11, 22, 7, 0))
  })

  it('runs one check at a time, so a slow one is not mistaken for a crash', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()
    world.now = AT
    let read!: () => void
    world.afterRead = () => new Promise<void>((resolve) => (read = resolve))
    const dispatched = new Promise<void>((resolve) => (world.dispatched = resolve))
    let finish!: () => void
    world.sendWaits = new Promise<void>((resolve) => (finish = resolve))

    const first = sends.runDue(VAULT)
    await settled()
    const second = sends.runDue(VAULT)
    await settled()
    world.afterRead = null
    read()
    await dispatched
    void sends.runDue(VAULT)
    await settled()

    expect((await only())?.state).toBe('sending')
    expect(await announced()).toEqual([])
    expect(await refusal(sends.sendNow(VAULT, (await only())!.id))).toBe('CONFLICT')

    finish()
    await Promise.all([first, second])
    expect(world.sent).toEqual(['r1'])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('keeps a send the person started from being held by the clock that lost to it', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()
    world.now = AT
    const reads: (() => void)[] = []
    world.afterRead = () => new Promise<void>((resolve) => reads.push(resolve))
    const dispatched = new Promise<void>((resolve) => (world.dispatched = resolve))
    let finish!: () => void
    world.sendWaits = new Promise<void>((resolve) => (finish = resolve))

    const tick = sends.runDue(VAULT)
    await settled()
    const now = sends.sendNow(VAULT, (await only())!.id)
    await settled()
    world.afterRead = null
    reads[1]!()
    await dispatched
    reads[0]!()
    await tick
    await sends.runDue(VAULT)

    expect((await only())?.state).toBe('sending')
    expect(await announced()).toEqual([])

    finish()
    expect(await now).toEqual({ outcome: 'sent' })
    expect(world.sent).toEqual(['r1'])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('does not send at the old time a message rescheduled while its draft was being checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    const { id } = (await only())!
    world.now = AT
    const reads: (() => void)[] = []
    world.afterRead = () => new Promise<void>((resolve) => reads.push(resolve))

    const tick = sends.runDue(VAULT)
    await settled()
    const moved = sends.reschedule(VAULT, id, AT + 24 * 60 * MINUTE)
    await settled()
    reads[1]!()
    expect(await moved).toEqual({ outcome: 'scheduled' })
    reads[0]!()
    await tick

    expect(world.sent).toEqual([])
    expect(await only()).toMatchObject({ state: 'scheduled', sendAt: AT + 24 * 60 * MINUTE })
  })

  it('holds a message whose time ran out while its draft was being checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT + 4 * MINUTE
    world.afterRead = async () => {
      world.now = AT + LATE
    }

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('missed')
  })

  it('does not send when the account stops being current after the draft was checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    world.afterRead = async () => {
      world.current = false
    }

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('account-changed')
  })

  it('stops checking once the vault is no longer the active one', async () => {
    const { world, sends, schedule } = await rig()
    world.drafts.set('r2', draft({ draftId: 'r2' }))
    await schedule('r1')
    await schedule('r2')
    world.now = AT
    world.reads.length = 0
    const vault = new AbortController()
    world.afterRead = async () => vault.abort()

    await sends.runDue(VAULT, vault.signal)
    expect(world.sent).toEqual([])
    expect(world.reads).toHaveLength(1)
    expect((await sends.list(VAULT)).map((entry) => entry.state)).toEqual([
      'scheduled',
      'scheduled',
    ])
  })

  it('holds a pre-dispatch readiness failure for the person to review', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()
    world.sendFails = new ScheduledSendNotDispatched('Holi could not reach Google.')

    world.now = AT
    await sends.runDue(VAULT)
    expect((await only())?.hold).toBe('refused')
    expect(await announced()).toEqual(['refused'])

    world.sendFails = null
    world.now = AT + 10_000
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
  })

  it('holds a send Google refused, with what Google said', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.sendFails = new GoogleApiError('unknown', 400, 'Invalid To header')

    world.now = AT
    await sends.runDue(VAULT)
    expect(await only()).toMatchObject({ hold: 'refused', detail: 'Invalid To header' })
  })

  it('lets an unconfirmed message be sent only once its first try must have ended', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.sendFails = new GoogleWriteUncertainError(new TypeError('socket closed'))
    world.now = AT
    await sends.runDue(VAULT)
    const { id } = (await only())!
    world.sendFails = null

    expect(await refusal(sends.reschedule(VAULT, id, AT + 60 * MINUTE))).toBe('CONFLICT')
    world.now = AT + UNCONFIRMED_SETTLE_MS - 1
    expect(await refusal(sends.sendNow(VAULT, id))).toBe('CONFLICT')
    expect(world.sent).toEqual([])

    world.now = AT + UNCONFIRMED_SETTLE_MS
    world.drafts.delete('r1')
    expect(await sends.sendNow(VAULT, id)).toEqual({ outcome: 'held', hold: 'draft-gone' })
    expect(world.sent).toEqual([])
  })

  it('does not send a held message rescheduled after its draft changed', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT + LATE
    await sends.runDue(VAULT)
    world.drafts.set('r1', draft({ subject: 'Another plan' }))

    const later = AT + 60 * MINUTE
    expect(await sends.reschedule(VAULT, (await only())!.id, later)).toEqual({
      outcome: 'held',
      hold: 'draft-changed',
    })
    world.now = later
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
  })

  it('hands a message the agent cancels to the person instead of removing it', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    await schedule()

    await sends.cancel(VAULT, (await only())!.id, 'agent')
    expect((await only())?.hold).toBe('cancelled-by-agent')
    expect(world.signals).toBe(1)
    expect(await announced()).toEqual(['cancelled-by-agent'])

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await sends.sendNow(VAULT, (await only())!.id)).toEqual({ outcome: 'sent' })
  })

  it('forgets the schedule of a draft that was sent or discarded by hand', async () => {
    const { world, sends, schedule, announced } = await rig()
    await schedule()

    await sends.leaving(ACCOUNT, 'r1', 'send', async () => undefined)
    expect(await sends.list(VAULT)).toEqual([])
    world.now = AT
    await sends.runDue(VAULT)
    expect(await announced()).toEqual([])
  })

  it('sets an unreadable schedule aside, says so once, and sends nothing from it', async () => {
    const { world, sends, schedule, file } = await rig()
    await schedule()
    await writeFile(file, '{"version":1,"vaults":{"ada/notes":[{"id":"x"}]}}')

    expect(await sends.list(VAULT)).toEqual([])
    await sends.holdConnection(ACCOUNT)
    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(world.lost).toBe(1)
    const aside = () =>
      readdir(dirname(file)).then((names) => names.filter((name) => name.includes('.unreadable')))
    expect(await aside()).toHaveLength(1)
    expect(await readFile(join(dirname(file), (await aside())[0]!), 'utf8')).toContain('"id":"x"')

    world.now = START + 1
    await writeFile(file, 'not json')
    expect(await sends.list(VAULT)).toEqual([])
    expect(await aside()).toHaveLength(2)

    world.now = START
    await schedule()
    expect(await sends.list(VAULT)).toHaveLength(1)
  })

  it('leaves a schedule from a newer Holi alone and sends nothing from it', async () => {
    const { world, sends, schedule, file } = await rig()
    await schedule()
    const newer = (await readFile(file, 'utf8')).replace('"version": 1', '"version": 2')
    await writeFile(file, newer)

    expect(await refusal(sends.list(VAULT))).toBe('UNAVAILABLE')
    expect(await refusal(schedule())).toBe('UNAVAILABLE')
    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(world.lost).toBe(0)
    expect(await readFile(file, 'utf8')).toBe(newer)
  })

  it('does not give a new time to a message that may already have gone', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.sendFails = new GoogleWriteUncertainError(new TypeError('socket closed'))
    world.now = AT
    await sends.runDue(VAULT)
    world.sendFails = null

    world.now = AT + 10_000
    const later = { connectionId: ACCOUNT, draftId: 'r1' }
    expect(
      await refusal(sends.schedule(VAULT, { ...later, origin: 'ui', sendAt: AT + MINUTE })),
    ).toBe('CONFLICT')
    expect(
      await refusal(
        sends.schedule(VAULT, {
          ...later,
          origin: 'agent',
          confirmed: {
            at: '2026-12-22T08:00',
            zone: 'Europe/Copenhagen',
            to: ['ada@syv.ai'],
            cc: [],
            bcc: [],
            replace: true,
          },
        }),
      ),
    ).toBe('CONFLICT')
    world.now = AT + 2 * MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('unconfirmed')
  })

  it('does not schedule again a draft that is being sent', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    const dispatched = new Promise<void>((resolve) => (world.dispatched = resolve))
    world.sendWaits = new Promise<void>(() => {})
    void sends.runDue(VAULT)
    await dispatched

    expect(
      await refusal(
        sends.schedule(VAULT, {
          connectionId: ACCOUNT,
          draftId: 'r1',
          origin: 'ui',
          sendAt: AT + 60 * MINUTE,
        }),
      ),
    ).toBe('CONFLICT')
    expect(await only()).toMatchObject({ state: 'sending', sendAt: AT })
  })

  it('refuses a send or discard by hand while the clock is sending that draft', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    const dispatched = new Promise<void>((resolve) => (world.dispatched = resolve))
    world.sendWaits = new Promise<void>(() => {})
    void sends.runDue(VAULT)
    await dispatched

    let ran = false
    const byHand = async () => {
      ran = true
    }
    expect(await refusal(sends.leaving(ACCOUNT, 'r1', 'send', byHand))).toBe('CONFLICT')
    expect(await refusal(sends.leaving(ACCOUNT, 'r1', 'discard', byHand))).toBe('CONFLICT')
    expect(ran).toBe(false)
    expect((await only())?.state).toBe('sending')
  })

  it('keeps the clock off a draft that is being sent by hand', async () => {
    const { world, sends, schedule, announced } = await rig()
    await schedule()
    world.now = AT
    let finish!: () => void
    const byHand = sends.leaving(
      ACCOUNT,
      'r1',
      'send',
      () => new Promise<void>((resolve) => (finish = resolve)),
    )
    await settled()

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await announced()).toEqual([])
    finish()
    await byHand
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('keeps the schedule when a send by hand fails, and holds it when its outcome is unknown', async () => {
    const { sends, schedule, only } = await rig()
    await schedule()
    const failing = (error: Error) =>
      sends
        .leaving(ACCOUNT, 'r1', 'send', async () => {
          throw error
        })
        .catch(() => undefined)

    await failing(new GoogleApiError('rate-limit', 429, 'slow down'))
    expect(await only()).toMatchObject({ state: 'scheduled', sendAt: AT })
    await failing(new GoogleWriteUncertainError(new TypeError('socket closed')))
    expect((await only())?.hold).toBe('unconfirmed')
  })

  it('does not send a held message whose reason changed while its draft was being checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT + LATE
    await sends.runDue(VAULT)
    const { id } = (await only())!
    const reads: (() => void)[] = []
    world.afterRead = () => new Promise<void>((resolve) => reads.push(resolve))

    const now = sends.sendNow(VAULT, id)
    await settled()
    world.drafts.set('r1', draft({ subject: 'Another plan' }))
    const moved = sends.reschedule(VAULT, id, AT + 60 * MINUTE)
    await settled()
    reads[1]!()
    expect(await moved).toEqual({ outcome: 'held', hold: 'draft-changed' })
    reads[0]!()

    expect(await now).toEqual({ outcome: 'unchanged' })
    expect(world.sent).toEqual([])
  })

  it('does not send when the vault stops being the active one as the send is claimed', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    const vault = new AbortController()
    world.afterRead = async () => {
      world.onClock = () => vault.abort()
    }

    await sends.runDue(VAULT, vault.signal)
    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('scheduled')
  })

  it.each(['read', 'token'] as const)(
    'leaves a message as it was when its vault stops during a %s that never answers',
    async (step) => {
      const { world, sends, schedule, only, announced } = await rig()
      const before = await schedule()
      world.now = AT
      world.neverAnswers = step
      const waiting = new Promise<void>((resolve) => (world.waits = resolve))
      const vault = new AbortController()
      const check = sends.runDue(VAULT, vault.signal)
      await waiting

      vault.abort()
      await check
      expect(world.sent).toEqual([])
      expect(await only()).toEqual(before)
      expect(await announced()).toEqual([])

      world.neverAnswers = null
      await sends.runDue(VAULT, new AbortController().signal)
      expect(world.sent).toEqual(['r1'])
    },
  )

  const announcedAsMissed = async () => {
    const made = await rig()
    await made.schedule()
    made.world.now = AT + 60 * MINUTE
    await made.sends.runDue(VAULT)
    expect(await made.announced()).toEqual(['missed'])
    return { ...made, before: (await made.only())! }
  }

  it.each(['read', 'token'] as const)(
    'puts back a held message and tells of it again when its vault stops while Send now waits for a %s',
    async (wait) => {
      const { world, sends, open, only, announced, before } = await announcedAsMissed()
      world.neverAnswers = wait
      const waiting = new Promise<void>((resolve) => (world.waits = resolve))
      const vault = new AbortController()
      const sending = sends.sendNow(VAULT, before.id, vault.signal)
      await waiting

      vault.abort()
      expect(await sending).toEqual({ outcome: 'stopped' })
      const { announced: _announced, ...untold } = before
      expect(await only()).toEqual(untold)
      const restarted = open()
      expect(await announced(restarted)).toEqual(['missed'])
      expect(await announced(restarted)).toEqual([])
    },
  )

  it.each([
    ['refused', new GoogleApiError('unknown', 400, 'Refused.')],
    ['unconfirmed', new GoogleWriteUncertainError(new Error('no answer'))],
  ])(
    'tells of a Send now that ends %s at the next start only when its vault stopped meanwhile',
    async (hold, failure) => {
      for (const stops of [false, true]) {
        const { world, sends, open, announced, before } = await announcedAsMissed()
        world.sendFails = failure
        const vault = new AbortController()
        world.beforeAnswer = () => {
          if (stops) vault.abort()
        }
        expect(await sends.sendNow(VAULT, before.id, vault.signal)).toEqual({
          outcome: 'held',
          hold,
        })
        const restarted = open()
        expect(await announced(restarted)).toEqual(stops ? [hold] : [])
        expect(await announced(restarted)).toEqual([])
      }
    },
  )

  it('does not tell again of a held message Send now could not reach Google for', async () => {
    const { world, sends, only, announced, before } = await announcedAsMissed()
    world.beforeDispatch = async () => {
      throw new ScheduledSendNotDispatched('Holi could not reach Google.')
    }
    expect(await refusal(sends.sendNow(VAULT, before.id, new AbortController().signal))).toBe(
      'UNAVAILABLE',
    )
    expect(await only()).toEqual(before)
    expect(await announced()).toEqual([])
  })

  it('keeps a message scheduled when its vault stops as the request is about to leave', async () => {
    const { world, sends, schedule, only } = await rig()
    const before = await schedule()
    world.now = AT
    const vault = new AbortController()
    world.beforeDispatch = async () => vault.abort()

    await sends.runDue(VAULT, vault.signal)
    expect(world.sent).toEqual([])
    expect(await only()).toEqual(before)
  })

  it.each([
    ['removes a message that was sent', null, undefined],
    [
      'holds a message whose outcome is unknown',
      new GoogleWriteUncertainError(new Error('no answer')),
      'unconfirmed',
    ],
  ])('%s when its vault stops after it left', async (_name, failure, hold) => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    let answer!: () => void
    world.sendWaits = new Promise<void>((resolve, reject) => {
      answer = () => (failure === null ? resolve() : reject(failure))
    })
    const left = new Promise<void>((resolve) => (world.dispatched = resolve))
    const vault = new AbortController()
    const check = sends.runDue(VAULT, vault.signal)
    await left

    vault.abort()
    expect((await only())?.state).toBe('sending')
    answer()
    await check
    expect((await only())?.hold).toBe(hold)
    expect(world.sent).toEqual(failure === null ? ['r1'] : [])
  })

  it('checks the time last, as the request is about to leave', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.now = AT
    world.beforeDispatch = async () => {
      world.now = AT + LATE
    }

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('missed')
  })

  it('announces once, when its vault is next activated, what was held meanwhile', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()

    await sends.holdConnection(ACCOUNT)
    expect((await sends.announceHeld('ada/other')).length).toBe(0)
    expect((await sends.announceHeld(VAULT)).map((entry) => entry.hold)).toEqual([
      'account-changed',
    ])
    expect(await sends.announceHeld(VAULT)).toEqual([])

    world.connected = true
    world.drafts.set('r1', draft({ subject: 'Another plan' }))
    await sends.sendNow(VAULT, (await only())!.id).catch(() => undefined)
    expect(await sends.announceHeld(VAULT)).toEqual([])
  })

  const unconfirmed = async () => {
    const made = await rig()
    await made.schedule()
    made.world.sendFails = new GoogleWriteUncertainError(new TypeError('socket closed'))
    made.world.now = AT
    await made.sends.runDue(VAULT)
    made.world.sendFails = null
    return made
  }

  it('does not let a send by hand repeat a message that may already have gone', async () => {
    const { world, sends, only } = await unconfirmed()
    let ran = 0
    const byHand = (mayHaveGone: boolean) =>
      refusal(
        sends.leaving(
          ACCOUNT,
          'r1',
          'send',
          async () => {
            ran++
          },
          { mayHaveGone },
        ),
      )

    world.now = AT + UNCONFIRMED_SETTLE_MS - 1
    expect(await byHand(true)).toBe('CONFLICT')
    world.now = AT + UNCONFIRMED_SETTLE_MS
    expect(await byHand(false)).toBe('CONFLICT')
    expect(ran).toBe(0)
    expect((await only())?.hold).toBe('unconfirmed')

    expect(await byHand(true)).toBeNull()
    expect(ran).toBe(1)
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('finds a message that did go, instead of sending it again by hand', async () => {
    const { world, sends, only } = await unconfirmed()
    world.drafts.delete('r1')
    world.now = AT + UNCONFIRMED_SETTLE_MS
    let ran = false
    const sent = sends.leaving(
      ACCOUNT,
      'r1',
      'send',
      async () => {
        ran = true
      },
      { mayHaveGone: true },
    )
    expect(await refusal(sent)).toBe('CONFLICT')
    expect(ran).toBe(false)
    expect((await only())?.hold).toBe('draft-gone')
  })

  it('does not send by hand a draft whose schedule changed while it was being checked', async () => {
    const { world, sends, only } = await unconfirmed()
    world.now = AT + UNCONFIRMED_SETTLE_MS
    const { id } = (await only())!
    world.afterRead = () => sends.cancel(VAULT, id, 'person')
    let ran = false
    const sent = sends.leaving(
      ACCOUNT,
      'r1',
      'send',
      async () => {
        ran = true
      },
      { mayHaveGone: true },
    )
    expect(await refusal(sent)).toBe('CONFLICT')
    expect(ran).toBe(false)
  })

  it('keeps the schedule when a discard by hand has an unknown outcome', async () => {
    const { sends, schedule, only } = await rig()
    await schedule()
    await sends
      .leaving(ACCOUNT, 'r1', 'discard', async () => {
        throw new GoogleWriteUncertainError(new TypeError('socket closed'))
      })
      .catch(() => undefined)
    expect(await only()).toMatchObject({ state: 'scheduled', sendAt: AT })
  })

  it('hands off the send before a claim notification can stop the vault', async () => {
    const { world, sends, schedule, only } = await rig()
    const entry = await schedule()
    const vault = new AbortController()
    let answer!: () => void
    world.sendWaits = new Promise<void>((resolve) => (answer = resolve))
    const unsubscribe = sends.onChange(() => {
      vault.abort()
      answer()
    })
    const result = await sends.sendNow(VAULT, entry.id, vault.signal)
    unsubscribe()
    expect(result).toEqual({ outcome: 'sent' })
    expect(world.sent).toEqual(['r1'])
    expect(await only()).toBeUndefined()
  })

  it('leaves a newly held message unannounced when the vault stops during publication', async () => {
    const { world, sends, schedule, only, announced } = await rig()
    const scheduled = await schedule()
    world.drafts.set('r1', draft({ subject: 'Changed plan' }))
    const vault = new AbortController()
    const unsubscribe = sends.onChange(() => vault.abort())

    await sends.sendNow(VAULT, scheduled.id, vault.signal)
    unsubscribe()

    expect((await only())?.hold).toBe('draft-changed')
    expect((await only())?.announced).toBeUndefined()
    expect(await announced()).toEqual(['draft-changed'])
  })

  it('announces a hold the clock made at the time', async () => {
    const { world, sends, schedule, announced } = await rig()
    await schedule()
    world.drafts.set('r1', draft({ subject: 'Another plan' }))
    world.now = AT
    await sends.runDue(VAULT)
    expect(await announced()).toEqual(['draft-changed'])
  })

  it('still sends and discards drafts by hand when the schedule cannot be read', async () => {
    const { sends, schedule, file } = await rig()
    await schedule()
    await writeFile(file, (await readFile(file, 'utf8')).replace('"version": 1', '"version": 2'))
    let ran = 0
    const work = async () => {
      ran++
    }
    await sends.leaving(ACCOUNT, 'r1', 'send', work)
    await sends.leaving(ACCOUNT, 'r9', 'discard', work)
    expect(ran).toBe(2)
  })

  it('says why, once, when a damaged schedule cannot be set aside', async () => {
    const { world, sends, file } = await rig()
    await writeFile(file, 'not json')
    await chmod(dirname(file), 0o555)
    try {
      expect(await refusal(sends.list(VAULT))).toBe('UNAVAILABLE')
      await sends.runDue(VAULT)
      await sends.runDue(VAULT)
      expect(world.logged).toHaveLength(1)
      let ran = false
      await sends.leaving(ACCOUNT, 'r1', 'send', async () => {
        ran = true
      })
      expect(ran).toBe(true)
    } finally {
      await chmod(dirname(file), 0o755)
    }
  })
})

describe('a local time as an instant', () => {
  it('reads a wall time in its zone', () => {
    expect(localInstant('2026-12-22T08:00', 'Europe/Copenhagen')).toEqual({
      ok: true,
      instant: Date.UTC(2026, 11, 22, 7, 0),
    })
    expect(localInstant('2027-07-01 08:00', 'America/New_York')).toEqual({
      ok: true,
      instant: Date.UTC(2027, 6, 1, 12, 0),
    })
  })

  it('refuses a time the clocks skip or repeat, and a date that does not exist', () => {
    expect(localInstant('2027-03-28T02:30', 'Europe/Copenhagen')).toEqual({
      ok: false,
      reason: 'nonexistent',
    })
    expect(localInstant('2027-10-31T02:30', 'Europe/Copenhagen')).toEqual({
      ok: false,
      reason: 'ambiguous',
    })
    expect(localInstant('2027-10-31T03:00', 'Europe/Copenhagen').ok).toBe(true)
    expect(localInstant('2027-02-30T08:00', 'Europe/Copenhagen')).toEqual({
      ok: false,
      reason: 'format',
    })
    expect(localInstant('2027-02-20T08:00', 'Mars/Olympus').ok).toBe(false)
  })
})
