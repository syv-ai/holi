/** Person-created meetings only. A submitted operation is immutable and recorded
 * before the POST, outside the vault. Reads never replay it. Event ids deduplicate
 * inserts; conference request ids alone do not. No queue or background sender.
 *
 * Google contracts: Calendar v3 events.insert (base32hex id, sendUpdates,
 * conferenceDataVersion), calendars.get (calendar.readonly already granted),
 * and conferenceProperties.allowedConferenceSolutionTypes. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CapabilityError,
  optionalStringParam,
  paramsObject,
  stringParam,
} from '../../../main/plugin-api'
import { GoogleApi, GoogleApiError } from './api'
import type { GoogleAccountsManager } from './accounts'

const BASE = 'https://www.googleapis.com/calendar/v3/calendars/primary'

export interface MeetingInput {
  operation: string
  sub: string
  title: string
  start: string
  end: string
  allDay: boolean
  location: string
  description?: string
  guests: string[]
  meet: boolean
}

export interface MeetingOperation {
  input: MeetingInput
  eventId: string
  conferenceRequestId: string
  fingerprint: string
  attempts: number
  accepted: boolean
  refused?: true
  dismissed?: boolean
  conference: 'none' | 'pending' | 'success' | 'failure'
  htmlLink: string | null
  conferenceUrl: string | null
}

export interface MeetingState {
  meetSupported: boolean
  operation: MeetingOperation | null
}

const bad = (message: string): never => {
  throw new CapabilityError('BAD_REQUEST', message)
}
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Narrow trusted shape; unknown fields can never reach events.insert. */
export function meetingParams(raw: unknown): MeetingInput {
  const p = paramsObject(raw)
  const operation = stringParam(p, 'operation')
  if (!uuid.test(operation)) bad('Invalid meeting operation.')
  const title = stringParam(p, 'title').trim()
  if (!title || title.length > 1000) bad('Give it a title (at most 1000 characters).')
  if (typeof p.allDay !== 'boolean' || typeof p.meet !== 'boolean') bad('Invalid meeting options.')
  const allDay = p.allDay as boolean
  const start = stringParam(p, 'start')
  const end = stringParam(p, 'end')
  for (const value of [start, end]) {
    const day = value.slice(0, 10)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      bad('Invalid meeting date.')
    if (allDay) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value
      )
        bad('Invalid meeting date.')
    } else if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))
    ) {
      bad('Meeting times must include a timezone.')
    }
  }
  if (Date.parse(end) <= Date.parse(start)) bad('It has to end after it starts.')
  if (!Array.isArray(p.guests) || p.guests.length > 100) bad('Use at most 100 guest addresses.')
  const guests: string[] = []
  for (const rawAddress of p.guests as unknown[]) {
    if (typeof rawAddress !== 'string') bad('Guests must be email addresses.')
    const address = (rawAddress as string).trim().toLowerCase()
    const [local = '', domain = ''] = address.split('@')
    if (
      address.length > 254 ||
      local.length > 64 ||
      local.startsWith('.') ||
      local.endsWith('.') ||
      local.includes('..') ||
      domain.split('.').some((label) => label.length > 63) ||
      !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
        address,
      )
    ) {
      bad('Enter a valid email address for each guest.')
    }
    if (!guests.includes(address)) guests.push(address)
  }
  return {
    operation: operation.toLowerCase(),
    sub: stringParam(p, 'sub'),
    title,
    start,
    end,
    allDay,
    location: (optionalStringParam(p, 'location') ?? '').trim(),
    ...(p.description === undefined
      ? {}
      : { description: optionalStringParam(p, 'description') ?? '' }),
    guests: guests.sort(),
    meet: p.meet as boolean,
  }
}

function bodyOf(op: MeetingOperation) {
  const i = op.input
  const endpoint = (value: string) =>
    i.allDay ? { date: value } : { dateTime: value, timeZone: 'UTC' }
  return {
    id: op.eventId,
    summary: i.title,
    start: endpoint(i.start),
    end: endpoint(i.end),
    ...(i.location ? { location: i.location } : {}),
    ...(i.description ? { description: i.description } : {}),
    ...(i.guests.length ? { attendees: i.guests.map((email) => ({ email })) } : {}),
    extendedProperties: { private: { holiMeeting: op.fingerprint } },
    ...(i.meet
      ? {
          conferenceData: {
            createRequest: {
              requestId: op.conferenceRequestId,
              conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
          },
        }
      : {}),
  }
}

interface CreatedEvent {
  id?: string
  summary?: string
  location?: string
  description?: string
  status?: string
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
  attendees?: { email?: string; self?: boolean }[]
  extendedProperties?: { private?: { holiMeeting?: string } }
  htmlLink?: string
  hangoutLink?: string
  conferenceData?: {
    createRequest?: { requestId?: string; status?: { statusCode?: string } }
    entryPoints?: { entryPointType?: string; uri?: string }[]
  }
}

function accept(op: MeetingOperation, event: CreatedEvent | null): boolean {
  if (
    !event ||
    event.id !== op.eventId ||
    event.status === 'cancelled' ||
    event.extendedProperties?.private?.holiMeeting !== op.fingerprint
  )
    return false
  const i = op.input
  const sameTime = (raw: string | undefined, expected: string) =>
    i.allDay ? raw === expected : Date.parse(raw ?? '') === Date.parse(expected)
  if (
    event.summary !== i.title ||
    (event.location ?? '') !== i.location ||
    (event.description ?? '') !== (i.description ?? '') ||
    !sameTime(event.start?.date ?? event.start?.dateTime, i.start) ||
    !sameTime(event.end?.date ?? event.end?.dateTime, i.end)
  )
    return false
  const guests = [
    ...new Set(
      (event.attendees ?? [])
        .filter((a) => !a.self || i.guests.includes(a.email?.toLowerCase() ?? ''))
        .map((a) => a.email?.toLowerCase()),
    ),
  ].sort()
  if (JSON.stringify(guests) !== JSON.stringify(i.guests)) return false
  op.accepted = true
  delete op.refused
  const safeUrl = (value: string | undefined, host: string) => {
    try {
      const u = new URL(value ?? '')
      return u.protocol === 'https:' && u.hostname === host ? u.href : null
    } catch {
      return null
    }
  }
  op.htmlLink =
    safeUrl(event.htmlLink, 'www.google.com') ?? safeUrl(event.htmlLink, 'calendar.google.com')
  if (i.meet) {
    const conference = event.conferenceData
    const code = conference?.createRequest?.status?.statusCode
    op.conferenceUrl = safeUrl(
      conference?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? event.hangoutLink,
      'meet.google.com',
    )
    op.conference = op.conferenceUrl ? 'success' : code === 'failure' ? 'failure' : 'pending'
  }
  return true
}

// Activations for different vaults share the same userData. Serialize by exact
// journal path even across those owners; unrelated accounts do not block each other.
const flights = new Map<string, Promise<unknown>>()
const submissions = new Map<string, { fingerprint: string; promise: Promise<MeetingOperation> }>()
async function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = flights.get(key) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(work)
  flights.set(key, next)
  try {
    return await next
  } finally {
    if (flights.get(key) === next) flights.delete(key)
  }
}

/** The consumed seam: state/recovery are read-only at Google; submit is the
 * sole outbound action. Clearing is allowed only once acceptance is known. */
export function createMeetingCreation(deps: {
  userData: string
  accounts: GoogleAccountsManager
  fetch?: typeof globalThis.fetch
}) {
  const ownedConnection = (remote: string, sub: string) => {
    const owned = deps.accounts.list(remote)
    const exact = owned.find((account) => account.sub === sub)
    if (exact) {
      const legacy = deps.accounts.legacyConnection(remote, exact.sub)
      return { connectionId: exact.sub, accountSub: legacy?.accountSub ?? exact.sub }
    }
    const matches = owned.flatMap((account) => {
      const legacy = deps.accounts.legacyConnection(remote, account.sub)
      return legacy?.accountSub === sub ? [legacy] : []
    })
    return matches.length === 1
      ? { connectionId: matches[0]!.connectionId, accountSub: matches[0]!.accountSub }
      : null
  }
  const pathFor = (remote: string, sub: string) => {
    const owner = ownedConnection(remote, sub)
    const receiptOwner = owner?.accountSub ?? sub
    return join(
      deps.userData,
      'google-meetings',
      `${hash(JSON.stringify([remote, receiptOwner]))}.json`,
    )
  }
  const assertBound = async (remote: string, sub: string) => {
    const owner = ownedConnection(remote, sub)
    const current = owner ? await deps.accounts.sessionFor(remote, owner.connectionId) : null
    if (!current || (current.accountSub !== sub && current.accountSub !== owner?.connectionId))
      throw new CapabilityError(
        'UNAUTHORIZED',
        'The Google account changed. Reopen the meeting in the original account.',
      )
    return current
  }
  const boundApi = async (remote: string, sub: string): Promise<GoogleApi> => {
    const session = await assertBound(remote, sub)
    return new GoogleApi({
      fetch: async (input, init) => {
        // Last async account check before handing the authenticated request to transport.
        await assertBound(remote, sub)
        if (session.accountSub === null)
          throw new CapabilityError('UNAUTHORIZED', 'The Google connection changed.')
        return (deps.fetch ?? globalThis.fetch)(input, init)
      },
      accessToken: async () => {
        const token = await session.getAccessToken()
        await assertBound(remote, sub)
        return token
      },
    })
  }
  const read = async (path: string): Promise<MeetingOperation | null> => {
    try {
      const op = JSON.parse(await readFile(path, 'utf8')) as MeetingOperation
      const input = meetingParams(op.input)
      if (
        op.fingerprint !== hash(JSON.stringify(input)) ||
        op.eventId !== input.operation.replaceAll('-', '') ||
        !uuid.test(op.conferenceRequestId) ||
        typeof op.accepted !== 'boolean' ||
        (op.refused !== undefined && op.refused !== true) ||
        !Number.isSafeInteger(op.attempts) ||
        op.attempts < 1 ||
        (op.dismissed !== undefined && (op.dismissed !== true || !op.accepted))
      )
        throw new Error('invalid journal')
      return op
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error(
        'Could not read the submitted meeting. Do not recreate it; check Google Calendar.',
      )
    }
  }
  const write = async (path: string, op: MeetingOperation) => {
    await mkdir(join(deps.userData, 'google-meetings'), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${randomUUID()}.tmp`
    const file = await open(tmp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(op))
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(tmp, path)
  }
  const supported = async (api: GoogleApi) => {
    const calendar = await api.get<{
      conferenceProperties?: { allowedConferenceSolutionTypes?: string[] }
    }>(BASE)
    return (
      calendar.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') ===
      true
    )
  }
  const recover = async (
    api: GoogleApi,
    path: string,
    op: MeetingOperation,
    onMissing?: () => void,
  ) => {
    try {
      const event = await api.get<CreatedEvent>(`${BASE}/events/${op.eventId}`)
      if (!accept(op, event))
        throw new Error(
          'The stored event does not match this meeting. Check Google Calendar; do not recreate it.',
        )
      await write(path, op)
    } catch (error) {
      if (!(error instanceof GoogleApiError && error.status === 404)) throw error
      // Not found is not proof that an earlier POST did not reach Google.
      // Retain the operation; only an explicit submit may retry the same id.
      onMissing?.()
    }
    return op
  }
  return {
    async state(remote: string, sub: string): Promise<MeetingState> {
      const path = pathFor(remote, sub)
      return serial(path, async () => {
        const api = await boundApi(remote, sub)
        const operation = await read(path)
        const meetSupported = await supported(api)
        await boundApi(remote, sub)
        return { meetSupported, operation: operation?.dismissed ? null : operation }
      })
    },
    async check(remote: string, sub: string): Promise<MeetingOperation | null> {
      const path = pathFor(remote, sub)
      return serial(path, async () => {
        const api = await boundApi(remote, sub)
        const op = await read(path)
        if (!op || op.dismissed) return null
        let missing = false
        const result = await recover(api, path, op, () => {
          missing = true
        })
        if (result.refused && missing) {
          await unlink(path)
          await boundApi(remote, sub)
          return null
        }
        await boundApi(remote, sub)
        return result
      })
    },
    async submit(remote: string, input: MeetingInput): Promise<MeetingOperation> {
      input = meetingParams(input)
      const path = pathFor(remote, input.sub)
      const fingerprint = hash(JSON.stringify(input))
      const active = submissions.get(path)
      if (active) {
        if (active.fingerprint !== fingerprint)
          throw new CapabilityError(
            'BAD_REQUEST',
            'A submitted meeting is unresolved. Check its status before creating another.',
          )
        return active.promise
      }
      // Serialization alone is not single-flight: after an unknown outcome a
      // queued double click would be a second POST. Share this exact result,
      // including uncertainty, with callers already overlapping this attempt.
      const promise = serial(path, async () => {
        const api = await boundApi(remote, input.sub)
        let op = await read(path)
        if (op?.dismissed && op.fingerprint !== fingerprint) op = null
        let recoveryFound: boolean | null = null
        if (op) {
          op = await recover(api, path, op, () => {
            recoveryFound = false
          })
          if (op.accepted) {
            await boundApi(remote, input.sub)
            return op
          }
          if (op.refused && recoveryFound === false) {
            // A previous first-send refusal plus exact-id 404 proves that this
            // rejected event was not created. Drop its evidence before any retry.
            delete op.refused
            await write(path, op)
            if (op.fingerprint !== fingerprint || op.input.operation !== input.operation) {
              await unlink(path)
              op = null
            }
          } else if (op.fingerprint !== fingerprint || op.input.operation !== input.operation) {
            throw new CapabilityError(
              'BAD_REQUEST',
              'A submitted meeting is unresolved. Check its status before creating another.',
            )
          }
        }
        if (input.meet && !(await supported(api)))
          throw new CapabilityError(
            'BAD_REQUEST',
            'Google Meet is not supported by this primary calendar.',
          )
        const firstAttempt = !op
        op ??= {
          input,
          eventId: input.operation.replaceAll('-', ''),
          conferenceRequestId: randomUUID(),
          fingerprint,
          attempts: 0,
          accepted: false,
          conference: input.meet ? 'pending' : 'none',
          htmlLink: null,
          conferenceUrl: null,
        }
        // A fresh explicit send supersedes any older refusal evidence. If this
        // delivery becomes unknown, that evidence must not authorize a later clear.
        delete op.refused
        op.attempts += 1
        await write(path, op)
        // No token/client can be resolved from a newly linked account.
        await boundApi(remote, input.sub)
        let definiteRefusal: GoogleApiError | null = null
        try {
          const event = await api.postJson<CreatedEvent>(
            `${BASE}/events?sendUpdates=${input.guests.length ? 'all' : 'none'}${input.meet ? '&conferenceDataVersion=1' : ''}`,
            bodyOf(op),
          )
          if (accept(op, event)) await write(path, op)
        } catch (error) {
          // Only a definite Google 4xx on the very first send can be a correctable
          // refusal. Conflicts, timeouts, transport errors and prior attempts stay uncertain.
          if (
            firstAttempt &&
            error instanceof GoogleApiError &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 401 &&
            error.status !== 408 &&
            error.status !== 409
          ) {
            definiteRefusal = error
            op.refused = true
            await write(path, op)
          }
        }
        // Bounded read-only recovery, also covering malformed 2xx responses and
        // asynchronous conference creation. No timer, replay or new event id.
        recoveryFound = null
        if (!op.accepted || op.conference === 'pending') {
          try {
            await recover(api, path, op, () => {
              recoveryFound = false
            })
          } catch {
            /* remains recoverable */
          }
        }
        if (definiteRefusal && !op.accepted) {
          if (recoveryFound === false) {
            // recover() returns unresolved only when the exact event id was 404.
            // Remove only this first, definitively refused attempt; preserve provider cause.
            await unlink(path)
          }
          throw new CapabilityError('BAD_REQUEST', definiteRefusal.message)
        }
        await boundApi(remote, input.sub)
        return op
      })
      submissions.set(path, { fingerprint, promise })
      try {
        return await promise
      } finally {
        if (submissions.get(path)?.promise === promise) submissions.delete(path)
      }
    },
    async finish(remote: string, sub: string, operation: string): Promise<void> {
      const path = pathFor(remote, sub)
      return serial(path, async () => {
        await boundApi(remote, sub)
        const op = await read(path)
        if (!op || op.input.operation !== operation || !op.accepted)
          throw new CapabilityError(
            'BAD_REQUEST',
            'Check the submitted meeting before dismissing it.',
          )
        op.dismissed = true
        await write(path, op)
      })
    },
  }
}

export type MeetingCreation = ReturnType<typeof createMeetingCreation>
