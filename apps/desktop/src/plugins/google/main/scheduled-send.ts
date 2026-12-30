import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { CapabilityError, JsonFileUnreadableError, jsonFileStore } from '../../../main/plugin-api'
import { GoogleApiError, isUncertainGoogleWrite } from './api'
import type { DraftBody } from './gmail'
import {
  localInstant,
  localInstantProblem,
  type ScheduledSend,
  type ScheduledSendHold,
  type ScheduledSendOutcome,
} from '../shared/scheduled-send'

const VERSION = 1
/** @public */
export const SEND_GRACE_MS = 20_000
/** @public */
export const UNCONFIRMED_SETTLE_MS = 60_000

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

export interface ScheduledMailbox {
  isCurrent(): boolean
  readDraft(draftId: string, signal?: AbortSignal): Promise<DraftBody>
  sendDraft(
    draftId: string,
    ready: () => Promise<void>,
    signalBeforeDispatch?: AbortSignal,
    dispatched?: () => void,
  ): Promise<void>
}

export interface AgentConfirmation {
  at: string
  zone: string
  to: readonly string[]
  cc: readonly string[]
  bcc: readonly string[]
  replace: boolean
  expectedFingerprint?: string
}

type ScheduleRequest = { connectionId: string; draftId: string } & (
  { origin: 'ui'; sendAt: number } | { origin: 'agent'; confirmed: AgentConfirmation }
)

interface ScheduledSendsDeps {
  userData: string
  mailbox(remote: string, connectionId: string): Promise<ScheduledMailbox | null>
  bindingId(remote: string, connectionId: string): Promise<string | null>
  assertExecution(remote: string, connectionId: string, bindingId?: string): Promise<void>
  now?: () => number
  zone?: () => string
  log?: (message: string) => void
}

export interface ScheduledSends {
  list(remote: string): Promise<ScheduledSend[]>
  schedule(remote: string, request: ScheduleRequest): Promise<ScheduledSend>
  reschedule(remote: string, id: string, sendAt: number): Promise<ScheduledSendOutcome>
  cancel(remote: string, id: string, by: 'person' | 'agent'): Promise<ScheduledSend | null>
  sendNow(remote: string, id: string, signal?: AbortSignal): Promise<ScheduledSendOutcome>
  runDue(remote: string, signal?: AbortSignal): Promise<void>
  recoverMissed(remote: string): Promise<void>
  holdConnection(connectionId: string): Promise<void>
  leaving<T>(
    connectionId: string,
    draftId: string,
    how: 'send' | 'discard',
    work: () => Promise<T>,
    options?: { mayHaveGone?: boolean },
  ): Promise<T>
  announceHeld(remote: string): Promise<ScheduledSend[]>
  onChange(listener: (remote: string) => void): () => void
  onHeld(listener: (remote: string) => void): () => void
  onLost(listener: () => void): () => void
}

function sendTiming(sendAt: number, now: number): 'early' | 'due' | 'missed' {
  if (now < sendAt) return 'early'
  return now - sendAt <= SEND_GRACE_MS ? 'due' : 'missed'
}

const addresses = (list: readonly { email: string }[]): string[] =>
  list.map((address) => address.email.trim().toLowerCase()).sort()

export function draftFingerprint(draft: DraftBody): string {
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
    (entry.bindingId === undefined ||
      (typeof entry.bindingId === 'string' && entry.bindingId.length > 0)) &&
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
    (entry.claimedAt === undefined || typeof entry.claimedAt === 'number') &&
    (entry.announced === undefined || entry.announced === true)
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
    Array.isArray(file.vaults) ||
    !Object.values(file.vaults).every((list) => Array.isArray(list) && list.every(isEntry))
  )
    throw new JsonFileUnreadableError()
  return file as ScheduleFile
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean => {
  const a = [...new Set(left.map((value) => value.trim().toLowerCase()))].sort()
  const b = [...new Set(right.map((value) => value.trim().toLowerCase()))].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

const RECONNECT = 'Reconnect the Google account this was scheduled from, then try again.'
const SENDING = 'That message is being sent right now.'

const describe = (error: unknown): string => {
  if (!(error instanceof Error)) return 'unknown error'
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? `${error.name} (${code})` : error.name
}

const NEWER =
  'The scheduled messages on this computer were written by a newer Holi. Update Holi to see ' +
  'them. Nothing is sent until then, and the drafts are still in Gmail.'
const STUCK =
  'Holi cannot read its list of scheduled messages on this computer, and could not set the ' +
  'damaged file aside. Nothing is scheduled or sent from it until that folder can be written.'
const NOT_SETTLED = 'Holi does not know yet whether this was sent. Wait a minute, then try again.'
const SEND_MAY_REPEAT =
  'This message was scheduled and may already have been sent. Check Sent first. To send it ' +
  'anyway, use Send now under Scheduled in Mail.'
const DRAFT_GONE = 'The draft is no longer in Gmail. It may already have been sent: check Sent.'
const unreadable = (error: unknown): boolean =>
  error instanceof CapabilityError && (error.message === NEWER || error.message === STUCK)

const storageFailure = (error: unknown): never => {
  if (!(error instanceof JsonFileUnreadableError)) throw error
  throw new CapabilityError('UNAVAILABLE', error.reason === 'newer' ? NEWER : STUCK)
}

const MAY_HAVE_GONE =
  'This message may already have been sent, so it cannot be given a new time. Check Sent, ' +
  'then send it now or remove it under Scheduled.'

const sameEntry = (left: ScheduledSend, right: ScheduledSend): boolean =>
  left.bindingId === right.bindingId &&
  left.hold === right.hold &&
  left.sendAt === right.sendAt &&
  left.fingerprint === right.fingerprint &&
  left.claimedAt === right.claimedAt

export function createScheduledSends(deps: ScheduledSendsDeps): ScheduledSends {
  const now = deps.now ?? (() => Date.now())
  const zone = deps.zone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const log = deps.log ?? ((message: string) => console.warn(`[google scheduled send] ${message}`))
  const file = join(deps.userData, 'google-scheduled-sends.json')
  const listeners = new Set<(remote: string) => void>()
  const heldListeners = new Set<(remote: string) => void>()
  const lostListeners = new Set<() => void>()
  const inFlight = new Map<string, symbol>()
  const ticks = new Map<string, { pending: Promise<void>; rerun: boolean; signal?: AbortSignal }>()
  const recoveryNeeded = new Set<string>()
  const recoveries = new Map<string, Promise<void>>()
  const recoveryGenerations = new Map<string, number>()
  let lostUntold = false
  const refusalsLogged = new Set<string>()
  const connections = new Map<string, { pending: boolean; failed: boolean }>()
  const changedSince = (id: string) => {
    const before = connections.get(id)
    return () => before !== connections.get(id) || before?.pending === true
  }
  const store = jsonFileStore<ScheduleFile>(file, parse, {
    mode: 0o600,
    orderedReads: true,
    skipUnchanged: true,
    guard: {
      version: VERSION,
      onSetAside: () => {
        log('the list of scheduled messages was unreadable and has been set aside')
        if (lostListeners.size === 0) lostUntold = true
        for (const listener of lostListeners) listener()
      },
    },
  })

  const readFile = async (): Promise<ScheduleFile> => {
    try {
      for (const [id, revision] of connections) if (revision.failed) await holdConnection(id)
      return await store.read()
    } catch (error) {
      return storageFailure(error)
    }
  }

  const entriesOf = async (remote: string): Promise<ScheduledSend[]> =>
    (await readFile()).vaults[remote] ?? []

  const notifyChanged = (remote: string) => {
    for (const listener of listeners) {
      try {
        listener(remote)
      } catch (error) {
        log(`a schedule change could not be announced: ${describe(error)}`)
      }
    }
  }

  async function change(
    remote: string,
    edit: (entries: ScheduledSend[]) => ScheduledSend[] | null,
    publishOwned?: () => boolean,
  ): Promise<void> {
    let wrote = false
    try {
      await store.update(
        (current) => {
          wrote = false
          const existing = current.vaults[remote] ?? []
          const next = edit(existing)
          if (next === null || next === existing) return current
          wrote = true
          const vaults = { ...current.vaults }
          if (next.length === 0) delete vaults[remote]
          else vaults[remote] = next
          return { version: VERSION, vaults }
        },
        undefined,
        publishOwned,
      )
    } catch (error) {
      storageFailure(error)
    }
    if (wrote && !publishOwned) notifyChanged(remote)
  }

  const toldHeld = (remote: string) => {
    for (const listener of heldListeners) listener(remote)
  }

  const find = async (remote: string, id: string): Promise<ScheduledSend> => {
    const entry = (await entriesOf(remote)).find((item) => item.id === id)
    if (!entry) throw new CapabilityError('NOT_FOUND', 'That scheduled message is gone.')
    return entry
  }

  async function move(
    remote: string,
    seen: ScheduledSend,
    to: (entry: ScheduledSend) => ScheduledSend | null,
    matched?: () => void,
    publishOwned?: () => boolean,
  ): Promise<ScheduledSend | null> {
    let moved: ScheduledSend | null = null
    await change(
      remote,
      (entries) => {
        moved = null
        const entry = entries.find((item) => item.id === seen.id)
        if (!entry || !sameEntry(entry, seen)) return null
        matched?.()
        const next = to(entry)
        moved = next ?? entry
        return entries.flatMap((item) =>
          item.id !== seen.id ? [item] : next === null ? [] : [next],
        )
      },
      publishOwned,
    )
    return moved
  }

  const held = (
    entry: ScheduledSend,
    hold: ScheduledSendHold,
    told: 'told' | 'untold',
    detail?: string,
  ): ScheduledSend => {
    const { detail: _detail, hold: _hold, announced: _announced, claimedAt, ...rest } = entry
    return {
      ...rest,
      state: 'held',
      hold,
      ...(told === 'told' ? { announced: true as const } : {}),
      ...(detail === undefined ? {} : { detail }),
      ...(hold === 'unconfirmed' && claimedAt !== undefined ? { claimedAt } : {}),
    }
  }

  const waiting = (entry: ScheduledSend, sendAt = entry.sendAt): ScheduledSend => {
    const {
      detail: _detail,
      hold: _hold,
      claimedAt: _claimedAt,
      announced: _announced,
      ...rest
    } = entry
    return { ...rest, state: 'scheduled', sendAt }
  }

  async function approvedDraft(
    entry: ScheduledSend,
    mailbox: ScheduledMailbox,
    signal?: AbortSignal,
  ): Promise<ScheduledSendHold | null> {
    let draft: DraftBody
    try {
      draft = await mailbox.readDraft(entry.draftId, signal)
    } catch (error) {
      if (error instanceof GoogleApiError && error.code === 'not-found') return 'draft-gone'
      throw error
    }
    return draftFingerprint(draft) === entry.fingerprint ? null : 'draft-changed'
  }

  async function holdConnection(connectionId: string) {
    const revision = { pending: true, failed: false }
    connections.set(connectionId, revision)
    const mine = (item: ScheduledSend) =>
      item.connectionId === connectionId && item.state === 'scheduled'
    const affected: string[] = []
    await store
      .update((current) => {
        const vaults = { ...current.vaults }
        for (const [remote, entries] of Object.entries(vaults)) {
          if (!entries.some(mine)) continue
          affected.push(remote)
          vaults[remote] = entries.map((item) =>
            mine(item) ? held(item, 'account-changed', 'untold') : item,
          )
        }
        return affected.length === 0 ? current : { ...current, vaults }
      })
      .catch((error: unknown) => {
        revision.failed = true
        return storageFailure(error)
      })
    revision.pending = false
    for (const remote of affected) {
      notifyChanged(remote)
      toldHeld(remote)
    }
  }

  async function deliver(
    remote: string,
    seen: ScheduledSend,
    options: { onTime: boolean; signal?: AbortSignal },
  ): Promise<ScheduledSendOutcome> {
    const changed = changedSince(seen.connectionId)
    const told = (): 'told' | 'untold' =>
      options.onTime || options.signal?.aborted ? 'untold' : 'told'
    const putBack = (from: ScheduledSend) =>
      move(remote, from, () => {
        if (seen.state === 'scheduled' && changed()) return held(seen, 'account-changed', 'untold')
        const { announced, ...untold } = seen
        return announced && told() === 'told' ? seen : untold
      })
    const takeBack = async (from: ScheduledSend): Promise<ScheduledSendOutcome> => {
      if (from !== seen || seen.announced) await putBack(from)
      return { outcome: 'stopped' }
    }
    const generation = recoveryGenerations.get(remote) ?? 0
    const hold = async (
      from: ScheduledSend,
      reason: ScheduledSendHold,
      detail?: string,
    ): Promise<ScheduledSendOutcome> => {
      const effectiveReason =
        from.hold === 'unconfirmed' && reason === 'draft-changed' ? 'unconfirmed' : reason
      const next = await move(remote, from, (current) =>
        held(
          current,
          effectiveReason,
          told(),
          effectiveReason === 'unconfirmed' ? undefined : detail,
        ),
      )
      if (next === null) return { outcome: 'unchanged' }
      if (options.signal?.aborted && next.announced) {
        await move(remote, next, (current) => {
          const { announced: _announced, ...untold } = current
          return untold
        })
      }
      return { outcome: 'held', hold: effectiveReason }
    }

    const mailbox = await deps.mailbox(remote, seen.connectionId)
    if (options.signal?.aborted) return takeBack(seen)
    if (mailbox === null) {
      if (!options.onTime) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      return hold(seen, 'account-changed')
    }
    let problem: ScheduledSendHold | null
    try {
      problem = await approvedDraft(seen, mailbox, options.signal)
    } catch (error) {
      if (options.signal?.aborted) return takeBack(seen)
      throw error
    }
    if (options.signal?.aborted) return takeBack(seen)
    if (problem !== null) return hold(seen, problem)

    const mark = Symbol(seen.id)
    let claimed: ScheduledSend | null = null
    let unmatched = false
    let stopped: 'missed' | 'early' | 'account-changed' | null = null
    const publish = () => {
      if (generation !== (recoveryGenerations.get(remote) ?? 0)) stopped = 'missed'
      else if (changed() || !mailbox.isCurrent()) stopped = 'account-changed'
      else if (options.onTime) {
        const timing = sendTiming(seen.sendAt, now())
        if (timing !== 'due') stopped = timing
      }
      if (options.signal?.aborted || stopped !== null)
        throw new ScheduledSendNotDispatched('It was stopped before it left.')
      return true
    }
    const ready = async () => {
      claimed = await move(
        remote,
        seen,
        (current) => {
          const { detail: _detail, hold: _hold, announced: _announced, ...rest } = current
          return { ...rest, state: 'sending', claimedAt: now() }
        },
        () => inFlight.set(seen.id, mark),
        publish,
      )
      if (claimed === null) {
        unmatched = true
        throw new ScheduledSendNotDispatched('The schedule changed before it left.')
      }
      try {
        await deps.assertExecution(remote, seen.connectionId, seen.bindingId)
      } catch {
        stopped = 'account-changed'
        throw new ScheduledSendNotDispatched('The Google service binding changed before dispatch.')
      }
    }
    try {
      try {
        await mailbox.sendDraft(
          seen.draftId,
          async () => {
            await deps.assertExecution(remote, seen.connectionId, seen.bindingId)
            await ready()
          },
          options.signal,
          () => notifyChanged(remote),
        )
      } catch (error) {
        const reason = stopped
        const cancelled =
          options.signal?.aborted === true && error instanceof ScheduledSendNotDispatched
        if (cancelled) return await takeBack(claimed ?? seen)
        if (error instanceof ScheduledSendNotDispatched && changed() && seen.state === 'scheduled')
          return await hold(claimed ?? seen, 'account-changed')
        if (reason === 'early') {
          if (claimed !== null) await putBack(claimed)
          return { outcome: 'unchanged' }
        }
        if (reason !== null && options.onTime) return await hold(claimed ?? seen, reason)
        if (error instanceof ScheduledSendNotDispatched) {
          if (claimed !== null) await putBack(claimed)
          if (unmatched) return { outcome: 'unchanged' }
          if (options.onTime) throw error
          throw new CapabilityError(
            'UNAVAILABLE',
            reason === null ? `${error.message} Nothing was sent.` : RECONNECT,
          )
        }
        if (claimed === null) throw error
        return error instanceof GoogleApiError
          ? await hold(claimed, 'refused', error.message)
          : await hold(claimed, 'unconfirmed')
      }
      if (claimed !== null) await move(remote, claimed, () => null)
      return { outcome: 'sent' }
    } finally {
      if (inFlight.get(seen.id) === mark) inFlight.delete(seen.id)
    }
  }

  async function sweep(remote: string, signal?: AbortSignal): Promise<void> {
    let newlyHeld = false
    try {
      for (const entry of await entriesOf(remote)) {
        if (signal?.aborted || recoveryNeeded.has(remote)) break
        if (entry.state === 'sending') {
          if (inFlight.has(entry.id)) continue
          if (await move(remote, entry, (current) => held(current, 'unconfirmed', 'untold')))
            newlyHeld = true
          continue
        }
        if (entry.state !== 'scheduled') continue
        const timing = sendTiming(entry.sendAt, now())
        if (timing === 'early') continue
        if (timing === 'missed') {
          if (await move(remote, entry, (current) => held(current, 'missed', 'untold')))
            newlyHeld = true
          continue
        }
        try {
          const result = await deliver(remote, entry, { onTime: true, signal })
          if (result.outcome === 'held') newlyHeld = true
        } catch (error) {
          if (
            await move(remote, entry, (current) =>
              held(current, 'refused', 'untold', describe(error)),
            )
          ) {
            newlyHeld = true
          }
          log(`a scheduled message could not go out yet: ${describe(error)}`)
        }
      }
    } finally {
      if (newlyHeld) toldHeld(remote)
    }
  }

  return {
    async list(remote) {
      return [...(await entriesOf(remote))].sort((a, b) => a.sendAt - b.sendAt)
    },

    async schedule(remote, request) {
      if (connections.get(request.connectionId)?.failed) await holdConnection(request.connectionId)
      const changed = changedSince(request.connectionId)
      const mailbox = await deps.mailbox(remote, request.connectionId)
      if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      let draft: DraftBody
      try {
        draft = await mailbox.readDraft(request.draftId)
      } catch (error) {
        if (error instanceof GoogleApiError && error.code === 'not-found')
          throw new CapabilityError('NOT_FOUND', 'That draft is not in Gmail.')
        throw error
      }
      const to = addresses(draft.to)
      const cc = addresses(draft.cc)
      const bcc = addresses(draft.bcc)
      if (to.length + cc.length + bcc.length === 0)
        throw new CapabilityError('BAD_REQUEST', 'That draft has no recipients.')
      const timeZone = zone()
      let sendAt: number
      if (request.origin === 'agent') {
        const { confirmed } = request
        if (
          confirmed.expectedFingerprint !== undefined &&
          draftFingerprint(draft) !== confirmed.expectedFingerprint
        )
          throw new CapabilityError(
            'CONFLICT',
            'The reviewed draft has changed. Review it again before scheduling.',
          )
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
      const bindingId = await deps.bindingId(remote, request.connectionId)
      if (bindingId === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      await deps.assertExecution(remote, request.connectionId, bindingId)
      if (!Number.isFinite(sendAt) || sendAt <= now())
        throw new CapabilityError('BAD_REQUEST', 'Choose a time in the future.')
      if (changed() || !mailbox.isCurrent()) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const entry: ScheduledSend = {
        id: randomUUID(),
        connectionId: request.connectionId,
        ...(bindingId === undefined ? {} : { bindingId }),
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
        if (existing.some((item) => item.hold === 'unconfirmed'))
          throw new CapabilityError('CONFLICT', MAY_HAVE_GONE)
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
        throw new CapabilityError('BAD_REQUEST', 'Choose a time in the future.')
      const entry = await find(remote, id)
      if (entry.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
      if (entry.hold === 'unconfirmed') throw new CapabilityError('CONFLICT', MAY_HAVE_GONE)
      const changed = changedSince(entry.connectionId)
      const mailbox = await deps.mailbox(remote, entry.connectionId)
      if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      await deps.assertExecution(remote, entry.connectionId, entry.bindingId)
      const problem = await approvedDraft(entry, mailbox)
      await deps.assertExecution(remote, entry.connectionId, entry.bindingId)
      if (changed() || !mailbox.isCurrent()) throw new CapabilityError('UNAVAILABLE', RECONNECT)
      const next = await move(remote, entry, (current) =>
        problem !== null
          ? held(current, problem, 'told')
          : { ...waiting(current, sendAt), timeZone: zone() },
      )
      if (next === null) return { outcome: 'unchanged' }
      try {
        await deps.assertExecution(remote, entry.connectionId, entry.bindingId)
      } catch {
        const invalidated = await move(remote, next, (current) =>
          held(current, 'account-changed', 'told'),
        )
        return invalidated === null
          ? { outcome: 'unchanged' }
          : { outcome: 'held', hold: 'account-changed' }
      }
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
        const next = held(entry, 'cancelled-by-agent', 'untold')
        kept = next
        newlyHeld = true
        return entries.map((item) => (item.id === id ? next : item))
      })
      if (newlyHeld) toldHeld(remote)
      return kept
    },

    async sendNow(remote, id, signal) {
      const entry = await find(remote, id)
      if (entry.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
      if (
        entry.hold === 'unconfirmed' &&
        now() - (entry.claimedAt ?? entry.sendAt) < UNCONFIRMED_SETTLE_MS
      )
        throw new CapabilityError('CONFLICT', NOT_SETTLED)
      return deliver(remote, entry, { onTime: false, signal })
    },

    runDue(remote, signal) {
      const recovery = recoveries.get(remote)
      if (recovery) return recovery.then(() => this.runDue(remote, signal))
      if (recoveryNeeded.has(remote)) return this.recoverMissed(remote)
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
          try {
            await sweep(remote, tick.signal)
          } catch (error) {
            if (!unreadable(error)) throw error
            const { message } = error as Error
            if (!refusalsLogged.has(message)) log(message)
            refusalsLogged.add(message)
          }
        } while (tick.rerun && !recoveryNeeded.has(remote) && tick.signal?.aborted !== true)
      })().finally(() => {
        ticks.delete(remote)
      })
      ticks.set(remote, tick)
      return tick.pending
    },

    recoverMissed(remote) {
      recoveryNeeded.add(remote)
      recoveryGenerations.set(remote, (recoveryGenerations.get(remote) ?? 0) + 1)
      const existing = recoveries.get(remote)
      if (existing) return existing
      const running = ticks.get(remote)?.pending ?? Promise.resolve()
      const recovery = (async () => {
        await running
        let newlyHeld = false
        try {
          for (const entry of await entriesOf(remote)) {
            if (entry.state !== 'scheduled' || entry.sendAt > now()) continue
            if (await move(remote, entry, (current) => held(current, 'missed', 'untold')))
              newlyHeld = true
          }
          recoveryNeeded.delete(remote)
        } finally {
          if (newlyHeld) toldHeld(remote)
        }
      })()
        .catch((error: unknown) => {
          const message = error instanceof CapabilityError ? error.message : describe(error)
          if (!refusalsLogged.has(message)) log(message)
          refusalsLogged.add(message)
        })
        .finally(() => {
          if (recoveries.get(remote) === recovery) recoveries.delete(remote)
        })
      recoveries.set(remote, recovery)
      return recovery
    },

    holdConnection,

    async leaving<T>(
      connectionId: string,
      draftId: string,
      how: 'send' | 'discard',
      work: () => Promise<T>,
      options: { mayHaveGone?: boolean } = {},
    ): Promise<T> {
      const mine = (item: ScheduledSend) =>
        item.connectionId === connectionId && item.draftId === draftId
      const changed = changedSince(connectionId)
      const vaults = await readFile().then(
        (read) => read.vaults,
        (error: unknown) => {
          if (unreadable(error)) return null
          throw error
        },
      )
      if (vaults === null) return work()
      const remote = Object.keys(vaults).find((key) => vaults[key]!.some(mine))
      const seen = remote === undefined ? undefined : vaults[remote]!.find(mine)
      if (remote === undefined || seen === undefined) return work()
      if (seen.state === 'sending') throw new CapabilityError('CONFLICT', SENDING)
      if (how === 'send' && seen.hold === 'unconfirmed') {
        if (now() - (seen.claimedAt ?? seen.sendAt) < UNCONFIRMED_SETTLE_MS)
          throw new CapabilityError('CONFLICT', NOT_SETTLED)
        if (options.mayHaveGone !== true) throw new CapabilityError('CONFLICT', SEND_MAY_REPEAT)
        const mailbox = await deps.mailbox(remote, connectionId)
        if (mailbox === null) throw new CapabilityError('UNAVAILABLE', RECONNECT)
        if ((await approvedDraft(seen, mailbox)) === 'draft-gone') {
          await move(remote, seen, (current) => held(current, 'draft-gone', 'told'))
          throw new CapabilityError('CONFLICT', DRAFT_GONE)
        }
      }
      const mark = Symbol(seen.id)
      try {
        const claimed = await move(
          remote,
          seen,
          (current) => ({ ...current, state: 'sending', claimedAt: now() }),
          () => inFlight.set(seen.id, mark),
        )
        if (claimed === null)
          throw new CapabilityError(
            'CONFLICT',
            'The schedule of that draft changed just now. Try again.',
          )
        let result: T
        try {
          result = await work()
        } catch (error) {
          const restored = await move(remote, claimed, (current) =>
            how === 'send' && isUncertainGoogleWrite(error)
              ? held(current, 'unconfirmed', 'told')
              : seen.state === 'scheduled' && changed()
                ? held(seen, 'account-changed', 'untold')
                : seen,
          )
          if (seen.state === 'scheduled' && restored?.hold === 'account-changed') toldHeld(remote)
          throw error
        }
        await move(remote, claimed, () => null)
        return result
      } finally {
        if (inFlight.get(seen.id) === mark) inFlight.delete(seen.id)
      }
    },

    async announceHeld(remote) {
      const untold = (item: ScheduledSend) => item.state === 'held' && item.announced !== true
      let found: ScheduledSend[] = []
      await change(remote, (entries) => {
        found = entries.filter(untold)
        return found.length === 0
          ? null
          : entries.map((item) => (untold(item) ? { ...item, announced: true as const } : item))
      })
      return found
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
