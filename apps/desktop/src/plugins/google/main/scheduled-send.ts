import { createHash, randomUUID } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { join } from 'node:path'
import { CapabilityError, jsonFileStore } from '../../../main/plugin-api'
import { GoogleApiError } from './api'
import type { DraftBody } from './gmail'
import {
  localInstant,
  localInstantProblem,
  type ScheduledSend,
  type ScheduledSendHold,
  type ScheduledSendOutcome,
} from '../shared/scheduled-send'

const VERSION = 1
const SEND_GRACE_MS = 5 * 60_000
const UNCONFIRMED_SETTLE_MS = 60_000

const HOLDS: readonly ScheduledSendHold[] = [
  'missed',
  'draft-changed',
  'draft-gone',
  'account-changed',
  'unconfirmed',
  'refused',
  'cancelled-by-agent',
]

interface ScheduleFile {
  version: 1
  vaults: Record<string, ScheduledSend[]>
}

export class ScheduledSendNotDispatched extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScheduledSendNotDispatched'
  }
}

class UnreadableSchedule extends Error {
  constructor() {
    super('invalid Google scheduled sends')
    this.name = 'UnreadableSchedule'
  }
}

interface ScheduledMailbox {
  isCurrent(): boolean
  readDraft(draftId: string): Promise<DraftBody>
  sendDraft(draftId: string): Promise<void>
}

export interface AgentConfirmation {
  at: string
  zone: string
  to: readonly string[]
  cc: readonly string[]
  bcc: readonly string[]
  replace: boolean
}

type ScheduleRequest = { connectionId: string; draftId: string } & (
  { origin: 'ui'; sendAt: number } | { origin: 'agent'; confirmed: AgentConfirmation }
)

interface ScheduledSendsDeps {
  userData: string
  mailbox(remote: string, connectionId: string): Promise<ScheduledMailbox | null>
  now?: () => number
  zone?: () => string
  log?: (message: string) => void
}

export interface ScheduledSends {
  list(remote: string): Promise<ScheduledSend[]>
  schedule(remote: string, request: ScheduleRequest): Promise<ScheduledSend>
  reschedule(remote: string, id: string, sendAt: number): Promise<ScheduledSendOutcome>
  cancel(remote: string, id: string, by: 'person' | 'agent'): Promise<ScheduledSend | null>
  sendNow(remote: string, id: string): Promise<ScheduledSendOutcome>
  runDue(remote: string, signal?: AbortSignal): Promise<void>
  holdConnection(connectionId: string): Promise<void>
  forgetDraft(connectionId: string, draftId: string): Promise<void>
  onChange(listener: (remote: string) => void): () => void
  onHeld(listener: (remote: string, entries: ScheduledSend[]) => void): () => void
  onLost(listener: () => void): () => void
}

function sendTiming(sendAt: number, now: number): 'early' | 'due' | 'missed' {
  if (now < sendAt) return 'early'
  return now - sendAt <= SEND_GRACE_MS ? 'due' : 'missed'
}

const addresses = (list: readonly { email: string }[]): string[] =>
  list.map((address) => address.email.trim().toLowerCase()).sort()

function draftFingerprint(draft: DraftBody): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        draft.threadId,
        draft.from,
        draft.replyTo,
        addresses(draft.to),
        addresses(draft.cc),
        addresses(draft.bcc),
        draft.subject,
        draft.text,
        draft.html,
        draft.attachments.map((part) => [
          part.filename,
          part.mimeType,
          part.disposition ?? null,
          part.contentId ?? null,
          createHash('sha256').update(part.data).digest('hex'),
        ]),
      ]),
    )
    .digest('hex')
}

function isEntry(value: unknown): value is ScheduledSend {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  const strings = (list: unknown) =>
    Array.isArray(list) && list.every((item) => typeof item === 'string')
  return (
    ['id', 'connectionId', 'draftId', 'fingerprint', 'timeZone', 'subject'].every(
      (key) => typeof entry[key] === 'string',
    ) &&
    typeof entry.sendAt === 'number' &&
    Number.isFinite(entry.sendAt) &&
    typeof entry.createdAt === 'number' &&
    strings(entry.to) &&
    strings(entry.cc) &&
    strings(entry.bcc) &&
    (entry.origin === 'ui' || entry.origin === 'agent') &&
    (entry.state === 'scheduled' ||
      entry.state === 'sending' ||
      (entry.state === 'held' && HOLDS.includes(entry.hold as ScheduledSendHold))) &&
    (entry.detail === undefined || typeof entry.detail === 'string') &&
    (entry.claimedAt === undefined || typeof entry.claimedAt === 'number')
  )
}

function parse(raw: unknown, text: string | null): ScheduleFile {
  if (raw === null && text === null) return { version: VERSION, vaults: {} }
  const file = raw as { version?: unknown; vaults?: unknown } | null
  if (
    typeof file !== 'object' ||
    file === null ||
    file.version !== VERSION ||
    typeof file.vaults !== 'object' ||
    file.vaults === null ||
    !Object.values(file.vaults).every((list) => Array.isArray(list) && list.every(isEntry))
  )
    throw new UnreadableSchedule()
  return file as ScheduleFile
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean => {
  const a = [...new Set(left.map((value) => value.trim().toLowerCase()))].sort()
  const b = [...new Set(right.map((value) => value.trim().toLowerCase()))].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

const RECONNECT = 'Reconnect the Google account this was scheduled from, then try again.'
const SENDING = 'that message is being sent right now'

const describe = (error: unknown): string => {
  if (!(error instanceof Error)) return 'unknown error'
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? `${error.name} (${code})` : error.name
}

const sameEntry = (left: ScheduledSend, right: ScheduledSend): boolean =>
  left.state === right.state &&
  left.hold === right.hold &&
  left.sendAt === right.sendAt &&
  left.fingerprint === right.fingerprint &&
  left.claimedAt === right.claimedAt

export function createScheduledSends(deps: ScheduledSendsDeps): ScheduledSends {
  const now = deps.now ?? (() => Date.now())
  const zone = deps.zone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const log = deps.log ?? ((message: string) => console.warn(`[google scheduled send] ${message}`))
  const file = join(deps.userData, 'google-scheduled-sends.json')
  const store = jsonFileStore<ScheduleFile>(file, parse, { mode: 0o600 })
  const listeners = new Set<(remote: string) => void>()
  const heldListeners = new Set<(remote: string, entries: ScheduledSend[]) => void>()
  const lostListeners = new Set<() => void>()
  const inFlight = new Map<string, symbol>()
  const ticks = new Map<string, { pending: Promise<void>; rerun: boolean; signal?: AbortSignal }>()
  let lostUntold = false

  async function recovering<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof UnreadableSchedule)) throw error
      const setAside = await rename(file, `${file}.unreadable`).then(
        () => true,
        () => false,
      )
      if (setAside) {
        log('the list of scheduled messages was unreadable and has been set aside')
        if (lostListeners.size === 0) lostUntold = true
        for (const listener of lostListeners) listener()
      }
      return work()
    }
  }

  const entriesOf = async (remote: string): Promise<ScheduledSend[]> =>
    (await recovering(() => store.read())).vaults[remote] ?? []

  async function change(
    remote: string,
    edit: (entries: ScheduledSend[]) => ScheduledSend[] | null,
  ): Promise<void> {
    let wrote = false
    await recovering(() =>
      store.update((current) => {
        wrote = false
        const next = edit(current.vaults[remote] ?? [])
        if (next === null) return current
        wrote = true
        const vaults = { ...current.vaults }
        if (next.length === 0) delete vaults[remote]
        else vaults[remote] = next
        return { version: VERSION, vaults }
      }),
    )
    if (wrote) {
      for (const listener of listeners) listener(remote)
    }
  }

  const toldHeld = (remote: string, entries: ScheduledSend[]) => {
    if (entries.length === 0) return
    for (const listener of heldListeners) listener(remote, entries)
  }

  const find = async (remote: string, id: string): Promise<ScheduledSend> => {
    const entry = (await entriesOf(remote)).find((item) => item.id === id)
    if (!entry) throw new CapabilityError('NOT_FOUND', 'that scheduled message is gone')
    return entry
  }

  async function move(
    remote: string,
    seen: ScheduledSend,
    to: (entry: ScheduledSend) => ScheduledSend | null,
    matched?: () => void,
  ): Promise<ScheduledSend | null> {
    let moved: ScheduledSend | null = null
    await change(remote, (entries) => {
      moved = null
      const entry = entries.find((item) => item.id === seen.id)
      if (!entry || !sameEntry(entry, seen)) return null
      matched?.()
      const next = to(entry)
      moved = next ?? entry
      return entries.flatMap((item) => (item.id !== seen.id ? [item] : next === null ? [] : [next]))
    })
    return moved
  }

  const held = (entry: ScheduledSend, hold: ScheduledSendHold, detail?: string): ScheduledSend => {
    const { detail: _detail, hold: _hold, claimedAt, ...rest } = entry
    return {
      ...rest,
      state: 'held',
      hold,
      ...(detail === undefined ? {} : { detail }),
      ...(hold === 'unconfirmed' && claimedAt !== undefined ? { claimedAt } : {}),
    }
  }

  const waiting = (entry: ScheduledSend, sendAt = entry.sendAt): ScheduledSend => {
    const { detail: _detail, hold: _hold, claimedAt: _claimedAt, ...rest } = entry
    return { ...rest, state: 'scheduled', sendAt }
  }

  async function approvedDraft(
    entry: ScheduledSend,
    mailbox: ScheduledMailbox,
  ): Promise<ScheduledSendHold | null> {
    let draft: DraftBody
    try {
      draft = await mailbox.readDraft(entry.draftId)
    } catch (error) {
      if (error instanceof GoogleApiError && error.code === 'not-found') return 'draft-gone'
      throw error
    }
    return draftFingerprint(draft) === entry.fingerprint ? null : 'draft-changed'
  }

  async function deliver(
    remote: string,
    seen: ScheduledSend,
    options: { onTime: boolean; signal?: AbortSignal },
  ): Promise<ScheduledSendOutcome> {
    const hold = async (
      from: ScheduledSend,
      reason: ScheduledSendHold,
      detail?: string,
    ): Promise<ScheduledSendOutcome> =>
      (await move(remote, from, (current) => held(current, reason, detail))) === null
        ? { outcome: 'unchanged' }
        : { outcome: 'held', hold: reason }

    const mailbox = await deps.mailbox(remote, seen.connectionId)
    if (mailbox === null) {
      if (!options.onTime) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      return hold(seen, 'account-changed')
    }
    const problem = await approvedDraft(seen, mailbox)
    if (problem !== null) return hold(seen, problem)
    if (options.signal?.aborted) return { outcome: 'unchanged' }

    const mark = Symbol(seen.id)
    try {
      const claimed = await move(
        remote,
        seen,
        (current) => {
          const { detail: _detail, hold: _hold, ...rest } = current
          return { ...rest, state: 'sending', claimedAt: now() }
        },
        () => inFlight.set(seen.id, mark),
      )
      if (claimed === null) return { outcome: 'unchanged' }
      if (options.signal?.aborted) {
        await move(remote, claimed, () => seen)
        return { outcome: 'unchanged' }
      }
      if (!mailbox.isCurrent()) {
        if (options.onTime) return await hold(claimed, 'account-changed')
        await move(remote, claimed, () => seen)
        throw new CapabilityError('UNAVAILABLE', RECONNECT)
      }
      if (options.onTime && sendTiming(seen.sendAt, now()) === 'missed')
        return await hold(claimed, 'missed')
      try {
        await mailbox.sendDraft(seen.draftId)
      } catch (error) {
        if (error instanceof ScheduledSendNotDispatched) {
          await move(remote, claimed, () => seen)
          if (options.onTime) throw error
          throw new CapabilityError('UNAVAILABLE', `${error.message} Nothing was sent.`)
        }
        return error instanceof GoogleApiError
          ? await hold(claimed, 'refused', error.message)
          : await hold(claimed, 'unconfirmed')
      }
      await move(remote, claimed, () => null)
      return { outcome: 'sent' }
    } finally {
      if (inFlight.get(seen.id) === mark) inFlight.delete(seen.id)
    }
  }

  async function sweep(remote: string, signal?: AbortSignal): Promise<void> {
    const newlyHeld: ScheduledSend[] = []
    const note = async (id: string) => {
      const entry = (await entriesOf(remote)).find((item) => item.id === id)
      if (entry?.state === 'held') newlyHeld.push(entry)
    }
    try {
      for (const entry of await entriesOf(remote)) {
        if (signal?.aborted) break
        if (entry.state === 'sending') {
          if (inFlight.has(entry.id)) continue
          if (await move(remote, entry, (current) => held(current, 'unconfirmed')))
            await note(entry.id)
          continue
        }
        if (entry.state !== 'scheduled') continue
        const timing = sendTiming(entry.sendAt, now())
        if (timing === 'early') continue
        if (timing === 'missed') {
          if (await move(remote, entry, (current) => held(current, 'missed'))) await note(entry.id)
          continue
        }
        try {
          const result = await deliver(remote, entry, { onTime: true, signal })
          if (result.outcome === 'held') await note(entry.id)
        } catch (error) {
          log(`a scheduled message could not go out yet: ${describe(error)}`)
        }
      }
    } finally {
      toldHeld(remote, newlyHeld)
    }
  }

  return {
    async list(remote) {
      return [...(await entriesOf(remote))].sort((a, b) => a.sendAt - b.sendAt)
    },

    async schedule(remote, request) {
      const mailbox = await deps.mailbox(remote, request.connectionId)
      if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      let draft: DraftBody
      try {
        draft = await mailbox.readDraft(request.draftId)
      } catch (error) {
        if (error instanceof GoogleApiError && error.code === 'not-found')
          throw new CapabilityError('NOT_FOUND', 'that draft is not in Gmail')
        throw error
      }
      const to = addresses(draft.to)
      const cc = addresses(draft.cc)
      const bcc = addresses(draft.bcc)
      if (to.length + cc.length + bcc.length === 0)
        throw new CapabilityError('BAD_REQUEST', 'that draft has no recipients')
      const timeZone = zone()
      let sendAt: number
      if (request.origin === 'agent') {
        const { confirmed } = request
        if (confirmed.zone !== timeZone)
          throw new CapabilityError(
            'BAD_REQUEST',
            `--zone must be this computer's time zone, ${timeZone}`,
          )
        if (
          !sameSet(confirmed.to, to) ||
          !sameSet(confirmed.cc, cc) ||
          !sameSet(confirmed.bcc, bcc)
        )
          throw new CapabilityError(
            'BAD_REQUEST',
            'the recipients in the command are not the recipients of the draft: ' +
              `repeat them exactly (--to ${to.join(',') || 'none'}` +
              (cc.length === 0 ? '' : ` --cc ${cc.join(',')}`) +
              (bcc.length === 0 ? '' : ` --bcc ${bcc.join(',')}`) +
              ')',
          )
        const local = localInstant(confirmed.at, timeZone)
        if (!local.ok)
          throw new CapabilityError(
            'BAD_REQUEST',
            local.reason === 'format'
              ? '--at must be YYYY-MM-DDTHH:MM, local time'
              : localInstantProblem(local.reason, timeZone),
          )
        sendAt = local.instant
      } else sendAt = request.sendAt
      if (!Number.isFinite(sendAt) || sendAt <= now())
        throw new CapabilityError('BAD_REQUEST', 'choose a time in the future')
      if (!mailbox.isCurrent()) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const entry: ScheduledSend = {
        id: randomUUID(),
        connectionId: request.connectionId,
        draftId: request.draftId,
        fingerprint: draftFingerprint(draft),
        sendAt,
        timeZone,
        to,
        cc,
        bcc,
        subject: draft.subject,
        origin: request.origin,
        createdAt: now(),
        state: 'scheduled',
      }
      await change(remote, (entries) => {
        const same = (item: ScheduledSend) =>
          item.connectionId === entry.connectionId && item.draftId === entry.draftId
        const existing = entries.filter(same)
        if (existing.some((item) => item.state === 'sending'))
          throw new CapabilityError('CONFLICT', SENDING)
        if (request.origin === 'agent' && request.confirmed.replace !== existing.length > 0)
          throw new CapabilityError(
            'CONFLICT',
            existing.length > 0
              ? 'that draft already has a scheduled time: add --replace to replace it, ' +
                  'so the approval says so'
              : 'that draft has no scheduled time to replace: leave out --replace',
          )
        return [...entries.filter((item) => !same(item)), entry]
      })
      return entry
    },

    async reschedule(remote, id, sendAt) {
      if (!Number.isFinite(sendAt) || sendAt <= now())
        throw new CapabilityError('BAD_REQUEST', 'choose a time in the future')
      const entry = await find(remote, id)
      if (entry.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
      if (entry.hold === 'unconfirmed')
        throw new CapabilityError(
          'CONFLICT',
          'this message may already have been sent, so it cannot be given a new time',
        )
      const mailbox = await deps.mailbox(remote, entry.connectionId)
      if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const problem = await approvedDraft(entry, mailbox)
      if (!mailbox.isCurrent()) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const next = await move(remote, entry, (current) =>
        problem !== null
          ? held(current, problem)
          : { ...waiting(current, sendAt), timeZone: zone() },
      )
      if (next === null) return { outcome: 'unchanged' }
      return problem === null ? { outcome: 'scheduled' } : { outcome: 'held', hold: problem }
    },

    async cancel(remote, id, by) {
      let kept: ScheduledSend | null = null
      let newlyHeld = false
      await change(remote, (entries) => {
        kept = null
        newlyHeld = false
        const entry = entries.find((item) => item.id === id)
        if (!entry) {
          if (by === 'agent')
            throw new CapabilityError('NOT_FOUND', 'no scheduled message has that id')
          return null
        }
        if (entry.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
        if (by === 'person') return entries.filter((item) => item.id !== id)
        if (entry.state === 'held') {
          kept = entry
          return null
        }
        const next = held(entry, 'cancelled-by-agent')
        kept = next
        newlyHeld = true
        return entries.map((item) => (item.id === id ? next : item))
      })
      if (newlyHeld && kept !== null) toldHeld(remote, [kept])
      return kept
    },

    async sendNow(remote, id) {
      const entry = await find(remote, id)
      if (entry.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
      if (
        entry.hold === 'unconfirmed' &&
        now() - (entry.claimedAt ?? entry.sendAt) < UNCONFIRMED_SETTLE_MS
      )
        throw new CapabilityError(
          'CONFLICT',
          'Holi does not know yet whether this was sent. Wait a minute, then try again.',
        )
      return deliver(remote, entry, { onTime: false })
    },

    runDue(remote, signal) {
      const running = ticks.get(remote)
      if (running) {
        running.rerun = true
        running.signal = signal
        return running.pending
      }
      const tick: { pending: Promise<void>; rerun: boolean; signal?: AbortSignal } = {
        pending: Promise.resolve(),
        rerun: false,
        signal,
      }
      tick.pending = (async () => {
        do {
          tick.rerun = false
          await sweep(remote, tick.signal)
        } while (tick.rerun && tick.signal?.aborted !== true)
      })().finally(() => {
        ticks.delete(remote)
      })
      ticks.set(remote, tick)
      return tick.pending
    },

    async holdConnection(connectionId) {
      const mine = (item: ScheduledSend) =>
        item.connectionId === connectionId && item.state === 'scheduled'
      const vaults = (await recovering(() => store.read())).vaults
      for (const remote of Object.keys(vaults)) {
        if (!vaults[remote]!.some(mine)) continue
        const newlyHeld: ScheduledSend[] = []
        await change(remote, (entries) => {
          newlyHeld.length = 0
          if (!entries.some(mine)) return null
          return entries.map((item) => {
            if (!mine(item)) return item
            const next = held(item, 'account-changed')
            newlyHeld.push(next)
            return next
          })
        })
        toldHeld(remote, newlyHeld)
      }
    },

    async forgetDraft(connectionId, draftId) {
      const mine = (item: ScheduledSend) =>
        item.connectionId === connectionId && item.draftId === draftId && item.state !== 'sending'
      const vaults = (await recovering(() => store.read())).vaults
      for (const remote of Object.keys(vaults)) {
        if (!vaults[remote]!.some(mine)) continue
        await change(remote, (entries) =>
          entries.some(mine) ? entries.filter((item) => !mine(item)) : null,
        )
      }
    },

    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    onHeld(listener) {
      heldListeners.add(listener)
      return () => heldListeners.delete(listener)
    },

    onLost(listener) {
      lostListeners.add(listener)
      if (lostUntold) {
        lostUntold = false
        listener()
      }
      return () => lostListeners.delete(listener)
    },
  }
}
