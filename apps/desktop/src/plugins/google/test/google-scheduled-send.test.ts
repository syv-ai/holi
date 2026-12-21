import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GoogleApiError, GoogleWriteUncertainError } from '../main/api'
import type { DraftBody } from '../main/gmail'
import { createScheduledSends } from '../main/scheduled-send'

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

const draft = (patch: Partial<DraftBody> = {}): DraftBody => ({
  draftId: 'r1',
  threadId: null,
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
    drafts: new Map<string, DraftBody>([['r1', draft()]]),
    sent: [] as string[],
    sendFails: null as unknown,
    sendHangs: null as (() => void) | null,
    readFails: null as unknown,
    afterRead: null as (() => Promise<void>) | null,
  }
  const mailbox: ScheduledMailbox = {
    isCurrent: () => world.current,
    readDraft: async (id) => {
      if (world.readFails !== null) throw world.readFails
      const found = world.drafts.get(id)
      if (!found) throw new GoogleApiError('not-found', 404, 'Requested entity was not found.')
      await world.afterRead?.()
      return found
    },
    sendDraft: async (id) => {
      if (world.sendFails !== null) throw world.sendFails
      if (world.sendHangs !== null) {
        world.sendHangs()
        return new Promise<never>(() => {})
      }
      world.sent.push(id)
      world.drafts.delete(id)
    },
  }
  const open = () =>
    createScheduledSends({
      userData,
      mailbox: async (remote, connectionId) =>
        world.connected && remote === VAULT && connectionId === ACCOUNT ? mailbox : null,
      now: () => world.now,
      zone: () => 'Europe/Copenhagen',
    })
  const sends = open()
  const schedule = () =>
    sends.schedule(VAULT, { connectionId: ACCOUNT, draftId: 'r1', origin: 'ui', sendAt: AT })
  const only = async (from = sends) => (await from.list(VAULT))[0]
  return { world, sends, open, schedule, only }
}

describe('scheduled sends', () => {
  it('sends an approved draft once its time comes, and not before', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()

    world.now = AT - MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.state).toBe('scheduled')

    world.now = AT + MINUTE
    await sends.runDue(VAULT)
    await sends.runDue(VAULT)
    expect(world.sent).toEqual(['r1'])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('holds a missed time instead of sending late, until the person sends it', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()

    world.now = AT + 6 * MINUTE
    const held = await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(held.map((entry) => entry.hold)).toEqual(['missed'])

    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])

    expect(await sends.sendNow(VAULT, (await only())!.id)).toEqual({ outcome: 'sent' })
    expect(world.sent).toEqual(['r1'])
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

  it('does not send a draft whose body or attachment changed', async () => {
    for (const patch of [
      { text: 'See you elsewhere.', html: '<p>See you elsewhere.</p>' },
      { attachments: [{ filename: 'a.txt', mimeType: 'text/plain', data: 'aGk' }] },
    ]) {
      const { world, sends, schedule, only } = await rig()
      await schedule()
      world.drafts.set('r1', draft(patch))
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

    world.now = AT + MINUTE
    await sends.runDue(VAULT)
    expect((await only())?.state).toBe('scheduled')

    world.now = AT + 6 * MINUTE
    world.readFails = null
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('missed')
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
    const { world, sends, open, schedule, only } = await rig()
    await schedule()
    world.now = AT
    const dispatched = new Promise<void>((resolve) => (world.sendHangs = resolve))
    void sends.runDue(VAULT)
    await dispatched
    expect((await only())?.state).toBe('sending')

    world.sendHangs = null
    const restarted = open()
    world.now = AT + MINUTE
    const held = await restarted.runDue(VAULT)
    expect(held.map((entry) => entry.hold)).toEqual(['unconfirmed'])
    await restarted.runDue(VAULT)
    expect(world.sent).toEqual([])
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

  it('holds a due send when its account is no longer connected to the vault', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    world.connected = false

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect((await only())?.hold).toBe('account-changed')
    await expect(sends.sendNow(VAULT, (await only())!.id)).rejects.toThrow(/Reconnect/)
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
    await sends.cancel('ada/other', entry!.id)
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

    await sends.cancel(VAULT, (await only())!.id)
    world.now = AT + 60 * MINUTE
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(world.drafts.has('r1')).toBe(true)
  })

  it('does not send a schedule cancelled while its draft was being checked', async () => {
    const { world, sends, schedule, only } = await rig()
    await schedule()
    const { id } = (await only())!
    world.afterRead = () => sends.cancel(VAULT, id)

    world.now = AT
    await sends.runDue(VAULT)
    expect(world.sent).toEqual([])
    expect(await sends.list(VAULT)).toEqual([])
  })

  it('schedules for the agent only what the command line showed', async () => {
    const { sends, only } = await rig()
    const agent = (confirmed: { at: string; zone: string; to: string[] }) =>
      sends.schedule(VAULT, {
        connectionId: ACCOUNT,
        draftId: 'r1',
        origin: 'agent',
        confirmed: { cc: [], bcc: [], ...confirmed },
      })

    await expect(
      agent({ at: '2026-12-22T08:00', zone: 'Europe/Copenhagen', to: ['eve@syv.ai'] }),
    ).rejects.toThrow(/recipients/)
    await expect(
      agent({ at: '2026-12-22T08:00', zone: 'America/New_York', to: ['ada@syv.ai'] }),
    ).rejects.toThrow(/Europe\/Copenhagen/)
    await expect(
      agent({ at: '2026-12-21T08:00', zone: 'Europe/Copenhagen', to: ['ada@syv.ai'] }),
    ).rejects.toThrow(/future/)
    await expect(
      agent({ at: '2027-03-28T02:30', zone: 'Europe/Copenhagen', to: ['ada@syv.ai'] }),
    ).rejects.toThrow(/exists/)
    expect(await sends.list(VAULT)).toEqual([])

    await agent({ at: '2026-12-22T08:00', zone: 'Europe/Copenhagen', to: ['Ada@syv.ai'] })
    expect((await only())?.sendAt).toBe(Date.UTC(2026, 11, 22, 7, 0))
  })
})
