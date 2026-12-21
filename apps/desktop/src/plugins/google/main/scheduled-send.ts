import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { TZDate } from '@date-fns/tz'
import { CapabilityError, jsonFileStore } from '../../../main/plugin-api'
import { GoogleApiError, isUncertainGoogleWrite } from './api'
import type { DraftBody } from './gmail'
import type {
  ScheduledSend,
  ScheduledSendHold,
  ScheduledSendOutcome,
} from '../shared/scheduled-send'

const VERSION = 1
const SEND_GRACE_MS = 5 * 60_000

const HOLDS: readonly ScheduledSendHold[] = [
  'missed',
  'draft-changed',
  'draft-gone',
  'account-changed',
  'unconfirmed',
  'refused',
]

interface ScheduleFile {
  version: 1
  vaults: Record<string, ScheduledSend[]>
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
}

type ScheduleRequest = { connectionId: string; draftId: string } & (
  { origin: 'ui'; sendAt: number } | { origin: 'agent'; confirmed: AgentConfirmation }
)

interface ScheduledSendsDeps {
  userData: string
  mailbox(remote: string, connectionId: string): Promise<ScheduledMailbox | null>
  now?: () => number
  zone?: () => string
}

export interface ScheduledSends {
  list(remote: string): Promise<ScheduledSend[]>
  schedule(remote: string, request: ScheduleRequest): Promise<ScheduledSend>
  reschedule(remote: string, id: string, sendAt: number): Promise<ScheduledSendOutcome>
  cancel(remote: string, id: string): Promise<void>
  sendNow(remote: string, id: string): Promise<ScheduledSendOutcome>
  runDue(remote: string, signal?: AbortSignal): Promise<ScheduledSend[]>
  holdConnection(connectionId: string): Promise<void>
  onChange(listener: (remote: string) => void): () => void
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
        addresses(draft.to),
        addresses(draft.cc),
        addresses(draft.bcc),
        draft.subject,
        draft.text,
        draft.html,
        draft.attachments.map((part) => [
          part.filename,
          part.mimeType,
          createHash('sha256').update(part.data).digest('hex'),
        ]),
      ]),
    )
    .digest('hex')
}

function localInstant(at: string, zone: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(at)
  if (!match) throw new CapabilityError('BAD_REQUEST', '--at must be YYYY-MM-DDTHH:MM, local time')
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ]
  let date: TZDate
  try {
    date = new TZDate(year, month - 1, day, hour, minute, zone)
  } catch {
    throw new CapabilityError('BAD_REQUEST', `unknown time zone: ${zone}`)
  }
  if (
    !Number.isFinite(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  )
    throw new CapabilityError('BAD_REQUEST', `${at} is not a time that exists in ${zone}`)
  return date.getTime()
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
    (entry.detail === undefined || typeof entry.detail === 'string')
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
    throw new Error('invalid Google scheduled sends')
  return file as ScheduleFile
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean => {
  const a = [...new Set(left.map((value) => value.trim().toLowerCase()))].sort()
  const b = [...new Set(right.map((value) => value.trim().toLowerCase()))].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

const RECONNECT = 'Reconnect the Google account this was scheduled from, then try again.'

export function createScheduledSends(deps: ScheduledSendsDeps): ScheduledSends {
  const now = deps.now ?? (() => Date.now())
  const zone = deps.zone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const store = jsonFileStore<ScheduleFile>(
    join(deps.userData, 'google-scheduled-sends.json'),
    parse,
    { mode: 0o600 },
  )
  const listeners = new Set<(remote: string) => void>()
  const inFlight = new Set<string>()
  const changed = (remote: string) => {
    for (const listener of listeners) listener(remote)
  }

  async function change(
    remote: string,
    edit: (entries: ScheduledSend[]) => ScheduledSend[] | null,
  ): Promise<void> {
    let wrote = false
    await store.update((current) => {
      const next = edit(current.vaults[remote] ?? [])
      if (next === null) return current
      wrote = true
      const vaults = { ...current.vaults }
      if (next.length === 0) delete vaults[remote]
      else vaults[remote] = next
      return { version: VERSION, vaults }
    })
    if (wrote) changed(remote)
  }

  const find = async (remote: string, id: string): Promise<ScheduledSend> => {
    const entry = ((await store.read()).vaults[remote] ?? []).find((item) => item.id === id)
    if (!entry) throw new CapabilityError('NOT_FOUND', 'that scheduled message is gone')
    return entry
  }

  async function move(
    remote: string,
    id: string,
    from: ScheduledSend['state'],
    to: (entry: ScheduledSend) => ScheduledSend | null,
  ): Promise<ScheduledSend | null> {
    let moved: ScheduledSend | null = null
    await change(remote, (entries) => {
      const entry = entries.find((item) => item.id === id)
      if (!entry || entry.state !== from) return null
      const next = to(entry)
      moved = next ?? entry
      return entries.flatMap((item) => (item.id !== id ? [item] : next === null ? [] : [next]))
    })
    return moved
  }

  const held = (entry: ScheduledSend, hold: ScheduledSendHold, detail?: string): ScheduledSend => {
    const { detail: _previous, ...rest } = entry
    return { ...rest, state: 'held', hold, ...(detail === undefined ? {} : { detail }) }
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
    entry: ScheduledSend,
    options: { onTime: boolean; signal?: AbortSignal },
  ): Promise<ScheduledSendOutcome> {
    const from = entry.state
    const hold = async (reason: ScheduledSendHold, detail?: string) => {
      const next = await move(remote, entry.id, from, (current) => held(current, reason, detail))
      return next === null ? null : ({ outcome: 'held', hold: reason } as const)
    }
    const mailbox = await deps.mailbox(remote, entry.connectionId)
    if (mailbox === null) {
      if (!options.onTime) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      return (await hold('account-changed')) ?? { outcome: 'unchanged' }
    }
    const problem = await approvedDraft(entry, mailbox)
    if (problem !== null) return (await hold(problem)) ?? { outcome: 'unchanged' }
    if (options.signal?.aborted || !mailbox.isCurrent()) return { outcome: 'unchanged' }
    if (options.onTime) {
      const timing = sendTiming(entry.sendAt, now())
      if (timing === 'missed') return (await hold('missed')) ?? { outcome: 'unchanged' }
      if (timing === 'early') return { outcome: 'unchanged' }
    }
    inFlight.add(entry.id)
    try {
      const claimed = await move(remote, entry.id, from, (current) => {
        const { hold: _hold, detail: _detail, ...rest } = current
        return { ...rest, state: 'sending' }
      })
      if (claimed === null) return { outcome: 'unchanged' }
      try {
        await mailbox.sendDraft(entry.draftId)
      } catch (error) {
        const uncertain = isUncertainGoogleWrite(error)
        const reason: ScheduledSendHold = uncertain ? 'unconfirmed' : 'refused'
        await move(remote, entry.id, 'sending', (current) =>
          held(current, reason, uncertain || !(error instanceof Error) ? undefined : error.message),
        )
        return { outcome: 'held', hold: reason }
      }
      await move(remote, entry.id, 'sending', () => null)
      return { outcome: 'sent' }
    } finally {
      inFlight.delete(entry.id)
    }
  }

  return {
    async list(remote) {
      return [...((await store.read()).vaults[remote] ?? [])].sort((a, b) => a.sendAt - b.sendAt)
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
        sendAt = localInstant(confirmed.at, timeZone)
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
        if (entries.some((item) => same(item) && item.state === 'sending'))
          throw new CapabilityError('CONFLICT', 'that draft is being sent right now')
        return [...entries.filter((item) => !same(item)), entry]
      })
      return entry
    },

    async reschedule(remote, id, sendAt) {
      if (!Number.isFinite(sendAt) || sendAt <= now())
        throw new CapabilityError('BAD_REQUEST', 'choose a time in the future')
      const entry = await find(remote, id)
      if (entry.state === 'sending')
        throw new CapabilityError('CONFLICT', 'that message is being sent right now')
      const mailbox = await deps.mailbox(remote, entry.connectionId)
      if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const problem = await approvedDraft(entry, mailbox)
      if (!mailbox.isCurrent()) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const next = await move(remote, id, entry.state, (current) => {
        if (problem !== null) return held(current, problem)
        const { hold: _hold, detail: _detail, ...rest } = current
        return { ...rest, state: 'scheduled', sendAt, timeZone: zone() }
      })
      if (next === null) return { outcome: 'unchanged' }
      return problem === null ? { outcome: 'scheduled' } : { outcome: 'held', hold: problem }
    },

    async cancel(remote, id) {
      await change(remote, (entries) => {
        const entry = entries.find((item) => item.id === id)
        if (!entry) return null
        if (entry.state === 'sending')
          throw new CapabilityError('CONFLICT', 'that message is being sent right now')
        return entries.filter((item) => item.id !== id)
      })
    },

    async sendNow(remote, id) {
      const entry = await find(remote, id)
      if (entry.state === 'sending')
        throw new CapabilityError('CONFLICT', 'that message is being sent right now')
      return deliver(remote, entry, { onTime: false })
    },

    async runDue(remote, signal) {
      const newlyHeld: ScheduledSend[] = []
      const note = async (id: string) => {
        const entry = ((await store.read()).vaults[remote] ?? []).find((item) => item.id === id)
        if (entry?.state === 'held') newlyHeld.push(entry)
      }
      for (const entry of (await store.read()).vaults[remote] ?? []) {
        if (signal?.aborted) break
        if (entry.state === 'sending') {
          if (inFlight.has(entry.id)) continue
          if (await move(remote, entry.id, 'sending', (current) => held(current, 'unconfirmed')))
            await note(entry.id)
          continue
        }
        if (entry.state !== 'scheduled') continue
        const timing = sendTiming(entry.sendAt, now())
        if (timing === 'early') continue
        if (timing === 'missed') {
          if (await move(remote, entry.id, 'scheduled', (current) => held(current, 'missed')))
            await note(entry.id)
          continue
        }
        try {
          const result = await deliver(remote, entry, { onTime: true, signal })
          if (result.outcome === 'held') await note(entry.id)
        } catch {
          continue
        }
      }
      return newlyHeld
    },

    async holdConnection(connectionId) {
      const remotes = Object.entries((await store.read()).vaults)
        .filter(([, entries]) =>
          entries.some((item) => item.connectionId === connectionId && item.state === 'scheduled'),
        )
        .map(([remote]) => remote)
      for (const remote of remotes)
        await change(remote, (entries) =>
          entries.map((item) =>
            item.connectionId === connectionId && item.state === 'scheduled'
              ? held(item, 'account-changed')
              : item,
          ),
        )
    },

    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
