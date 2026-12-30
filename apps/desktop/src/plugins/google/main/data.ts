import { GoogleApiError, GoogleWriteUncertainError, type GoogleApi } from './api'
import type { GoogleCache } from './cache'
import {
  listAgenda,
  type AgendaWindow,
  type CalendarEvent,
  type CalendarOverrides,
} from './calendar'
import {
  archiveThread,
  deleteDraft,
  listSendAs,
  fetchMessageAttachments,
  saveDraft as saveGmailDraft,
  sendDraft,
  readDraft,
  sendInThread,
  sendMessage,
  setThreadRead,
  setThreadStarred,
  trashThread,
  unarchiveThread,
  untrashThread,
  type ListThreadsOptions,
  type MailPage,
  type MailThreadSummary,
  fetchThreadMetadata,
  summarizeThreadMetadata,
  type ThreadMetadata,
} from './gmail'
import type { MailAddress } from './gmail-headers'
import { readGuestSuggestions, type GuestSuggestionsResult } from './guest-suggestions'
import type { MailPart, OutgoingMail } from './mime'
import {
  DEFAULT_MAIL_MARKER_PREFERENCES,
  normalizeMailMarkerPreferences,
  type MailMarkerPreferences,
} from '../shared/mail-markers'
import { cacheKey, syncThreads, type MailListRead } from './mail-sync'
import { listContacts, readContacts } from './people'
import { draftFingerprint } from './scheduled-send'
import { threadHasStarredMessage } from './gmail'
import {
  isMailMarker,
  validateBatch,
  validateThreadId,
  type MailMarkerStore,
  type MarkerValue,
} from './markers'

export interface GoogleData {
  agenda(window: AgendaWindow, overrides: CalendarOverrides): Promise<CalendarEvent[]>
  fetchAgenda(
    window: AgendaWindow,
    overrides: CalendarOverrides,
    signal?: AbortSignal,
  ): Promise<CalendarEvent[]>
  cachedAgenda(window: AgendaWindow, overrides: CalendarOverrides): CalendarEvent[] | null
  threads(options: ListThreadsOptions, context?: MailListRead): Promise<MailPage>
  mailListDetails(
    ids: readonly string[],
    assertCurrent?: () => void | Promise<void>,
  ): Promise<Partial<MailThreadSummary>[]>
  contacts(): Promise<MailAddress[]>
  guestSuggestions(
    overrides: CalendarOverrides,
    assertCurrent: () => void,
    refresh?: boolean,
  ): Promise<GuestSuggestionsResult>
  setRead(id: string, read: boolean, client?: GoogleApi): Promise<void>
  setStarred(
    id: string,
    starred: boolean,
    validate?: () => Promise<void>,
    client?: GoogleApi,
  ): Promise<void>
  mailMarkerAnnotations(
    ids: readonly string[],
    validate?: () => Promise<void>,
  ): Promise<Record<string, MarkerValue>>
  mailMarkers(
    ids: readonly string[],
    validate?: () => Promise<void>,
  ): Promise<Record<string, MarkerValue>>
  setMailMarker(id: string, marker: MarkerValue, validate?: () => Promise<void>): Promise<void>
  mailMarkerPreferences(validate?: () => Promise<void>): Promise<MailMarkerPreferences>
  setMailMarkerPreferences(
    preferences: MailMarkerPreferences,
    validate?: () => Promise<void>,
  ): Promise<void>
  archive(id: string, client?: GoogleApi): Promise<void>
  trash(id: string, client?: GoogleApi): Promise<void>
  unarchive(id: string): Promise<void>
  untrash(id: string): Promise<void>
  sendMail(input: ComposeWrite, client?: GoogleApi): Promise<{ id: string | null }>
  saveDraft(input: ComposeWrite): Promise<{ id: string | null }>
  discardDraft(input: { draftId: string; threadId?: string }): Promise<void>
  sendAs(): Promise<string[]>
  ensureShape(): void
  forget(): void
}

export interface ComposeWrite {
  mail: OutgoingMail
  expectedFingerprint?: string
  draftId?: string
  threadId?: string
  forwardOf?: { messageId: string }
  attachments?: MailPart[]
}

export interface GoogleDataDeps {
  api: (signal?: AbortSignal) => GoogleApi
  cache: GoogleCache
  markers?: MailMarkerStore
}

export function createGoogleData({
  api,
  cache,
  markers = memoryMarkers(),
}: GoogleDataDeps): GoogleData {
  let addressBook: Promise<MailAddress[]> | null = null
  let aliases: Promise<string[]> | null = null

  let forwarded: { messageId: string; bytes: Promise<MailPart[]> } | null = null
  const mailReads = new Map<string, { signature: string; pending: Promise<MailPage> }>()
  const capturedMetadata = new Map<string, ThreadMetadata>()
  let retired = false
  let guestCorpus: { key: string; expires: number; result: GuestSuggestionsResult } | null = null
  let guestRequest = 0
  const assertActive = () => {
    if (retired) throw new Error('that Google account is no longer connected')
  }

  const resolved = async (input: ComposeWrite): Promise<OutgoingMail> => {
    if (input.forwardOf === undefined) return input.mail
    if (input.attachments !== undefined) return { ...input.mail, attachments: input.attachments }
    const { messageId } = input.forwardOf
    if (forwarded === null || forwarded.messageId !== messageId) {
      forwarded = { messageId, bytes: fetchMessageAttachments(api(), messageId) }
    }
    const pending = forwarded
    let attachments: MailPart[]
    try {
      attachments = await pending.bytes
      assertActive()
    } catch (error) {
      if (forwarded === pending) forwarded = null
      throw error
    }
    if (attachments.length === 0) return input.mail
    return { ...input.mail, attachments }
  }

  const draftDelta = (threadId: string | undefined, present: boolean): void => {
    if (threadId === undefined) return
    cache.patchThread(threadId, {
      added: present ? ['DRAFT'] : [],
      removed: present ? [] : ['DRAFT'],
    })
  }

  async function write<T>(send: () => Promise<T>, record: () => void): Promise<T> {
    assertActive()
    const result = await send()
    if (!retired) record()
    return result
  }

  const validateRequest = async (validate?: () => Promise<void>) => {
    assertActive()
    await validate?.()
    assertActive()
  }

  const setStarred = (
    id: string,
    starred: boolean,
    validate?: () => Promise<void>,
    client?: GoogleApi,
  ) => {
    validateThreadId(id)
    return markers.runExclusive(id, async () => {
      assertActive()
      await validate?.()
      const prior = await markers.read([id], validate)
      assertActive()
      await validate?.()
      assertActive()
      const next = starred ? (prior[id] ?? 'yellow-star') : null
      await setThreadStarred(client ?? api(), id, starred, () => validateRequest(validate))
      assertActive()
      cache.patchThread(id, {
        added: starred ? ['STARRED'] : [],
        removed: starred ? [] : ['STARRED'],
      })
      try {
        await validate?.()
        await markers.set(id, next, validate)
      } catch (error) {
        throw new Error(
          `Gmail star changed, but the personal marker was not saved: ${errorMessage(error)}`,
        )
      }
    })
  }

  return {
    async agenda(window, overrides) {
      assertActive()
      const events = await listAgenda(api(), window, { overrides })
      assertActive()
      cache.writeAgenda(agendaKey(window, overrides), events)
      return events
    },

    async fetchAgenda(window, overrides, signal) {
      assertActive()
      const events = await listAgenda(api(signal), window, { overrides, includeDeclined: false })
      assertActive()
      return events
    },

    cachedAgenda(window, overrides) {
      assertActive()
      return cache.readAgenda(agendaKey(window, overrides))
    },

    async threads(options, context) {
      const assertCurrent = () => {
        assertActive()
        context?.assertCurrent?.()
      }
      assertCurrent()
      const read = async () => {
        assertCurrent()
        let knownAddresses: string[] | undefined
        try {
          knownAddresses = context?.basic
            ? undefined
            : await (aliases ??= listSendAs(api()).catch((error: unknown) => {
                aliases = null
                throw error
              }))
        } catch (error) {
          if (
            error instanceof GoogleApiError &&
            (error.code === 'reconnect' || error.code === 'rate-limit')
          )
            throw error
        }
        assertCurrent()
        const result = await syncThreads(api(), cache, options, knownAddresses, {
          ...context,
          assertCurrent,
          ...(context?.basic
            ? {
                captureMetadata: (rows: ThreadMetadata[]) => {
                  assertCurrent()
                  for (const row of rows) {
                    capturedMetadata.delete(row.id)
                    if (row.kind === 'readable') capturedMetadata.set(row.id, row)
                  }
                  while (capturedMetadata.size > 500)
                    capturedMetadata.delete(capturedMetadata.keys().next().value!)
                },
              }
            : {}),
        })
        if (options.needsReply !== true) return result
        return {
          ...result,
          threads: result.threads.filter(
            (thread) =>
              thread.needsReply &&
              (thread.addressedAs === 'to' ||
                thread.addressedAs === 'unknown' ||
                (options.includeCc === true && thread.addressedAs === 'cc')) &&
              (options.includeAutomated === true || !thread.automated),
          ),
        }
      }
      const key = cacheKey(options)
      const signature = JSON.stringify([
        context?.bindingRevision,
        context?.uiList,
        !!context?.freshPage,
        !!context?.refresh,
        options.pageToken,
        options.needsReply,
        options.includeCc,
        options.includeAutomated,
        options.limit,
        context?.basic,
      ])
      const previous = mailReads.get(key)
      const sharesCache = !context?.basic && !context?.freshPage && !options.needsReply
      let pending: Promise<MailPage>
      if (!sharesCache) pending = read()
      else if (previous?.signature === signature) pending = previous.pending
      else {
        pending = previous ? previous.pending.then(read, read) : read()
        mailReads.set(key, { signature, pending })
      }
      try {
        return await pending
      } finally {
        if (sharesCache && mailReads.get(key)?.pending === pending) mailReads.delete(key)
        assertCurrent()
      }
    },

    async mailListDetails(ids, validate) {
      const check = async () => {
        assertActive()
        await validate?.()
        assertActive()
      }
      await check()
      const missing = ids.filter((id) => !capturedMetadata.has(id))
      const fetched = missing.length
        ? await fetchThreadMetadata(api(), missing, undefined, { failOnTransient: true })
        : []
      await check()
      for (const row of fetched) if (row.kind === 'readable') capturedMetadata.set(row.id, row)
      while (capturedMetadata.size > 500)
        capturedMetadata.delete(capturedMetadata.keys().next().value!)
      const rows = ids.flatMap((id) => {
        const row = capturedMetadata.get(id)
        return row?.kind === 'readable' ? [row] : []
      })
      let knownAddresses: string[] | undefined
      try {
        knownAddresses = await (aliases ??= listSendAs(api()))
      } catch {
        aliases = null
      }
      await check()
      const summaries = await summarizeThreadMetadata(api(), rows, knownAddresses, {
        strictLabels: true,
      })
      await check()
      return summaries.map(
        ({ id, labels, hasInvite, automated, automationUnknown, addressedAs }) => ({
          id,
          labels,
          hasInvite,
          automated,
          automationUnknown,
          addressedAs,
          detailsPending: false,
        }),
      )
    },

    async contacts() {
      assertActive()
      const result = await (addressBook ??= listContacts(api()))
      assertActive()
      return result
    },

    setRead(id, read, client = api()) {
      return write(
        () => setThreadRead(client, id, read),
        () =>
          cache.patchThread(id, {
            added: read ? [] : ['UNREAD'],
            removed: read ? ['UNREAD'] : [],
          }),
      )
    },

    setStarred,

    async mailMarkerAnnotations(ids, validate) {
      validateBatch(ids)
      await validate?.()
      assertActive()
      const stored = await markers.read(ids, validate)
      assertActive()
      await validate?.()
      return stored
    },

    mailMarkers(ids, validate) {
      validateBatch(ids)
      assertActive()
      return (async () => {
        await validate?.()
        const stored = await markers.read(ids, validate)
        assertActive()
        const result: Record<string, MarkerValue> = {}
        for (const id of ids) {
          await validate?.()
          const starred = await threadHasStarredMessage(api(), id)
          assertActive()
          await validate?.()
          result[id] = starred ? (stored[id] ?? 'yellow-star') : null
        }
        return result
      })()
    },

    mailMarkerPreferences(validate) {
      assertActive()
      return markers.preferences(validate)
    },

    setMailMarkerPreferences(preferences, validate) {
      assertActive()
      return markers.setPreferences(preferences, validate)
    },

    setMailMarker(id, marker, validate) {
      validateThreadId(id)
      if (marker !== null && !isMailMarker(marker)) throw new Error('invalid mail marker')
      return markers.runExclusive(id, async () => {
        assertActive()
        await validate?.()
        await markers.read([id], validate)
        assertActive()
        await validate?.()
        assertActive()
        const starred = marker !== null
        await setThreadStarred(api(), id, starred, () => validateRequest(validate))
        assertActive()
        cache.patchThread(id, {
          added: starred ? ['STARRED'] : [],
          removed: starred ? [] : ['STARRED'],
        })
        try {
          await validate?.()
          await markers.set(id, marker, validate)
        } catch (error) {
          throw new Error(
            `Gmail star changed, but the personal marker was not saved: ${errorMessage(error)}`,
          )
        }
      })
    },

    archive(id, client = api()) {
      return write(
        () => archiveThread(client, id),
        () => cache.dropThread(id),
      )
    },

    trash(id, client = api()) {
      return write(
        () => trashThread(client, id),
        () => cache.dropThread(id),
      )
    },

    unarchive(id) {
      return write(
        () => unarchiveThread(api(), id),
        () => undefined,
      )
    },

    untrash(id) {
      return write(
        () => untrashThread(api(), id),
        () => undefined,
      )
    },

    sendMail(input, client = api()) {
      const { draftId, threadId } = input
      return write(
        async () => {
          const sent =
            draftId !== undefined
              ? await (async () => {
                  if (input.expectedFingerprint !== undefined) {
                    const current = await readDraft(client, draftId)
                    if (draftFingerprint(current) !== input.expectedFingerprint)
                      throw new Error(
                        'The Gmail draft changed after review; review it again before sending',
                      )
                  }
                  return sendDraft(client, draftId)
                })()
              : threadId !== undefined
                ? await sendInThread(client, threadId, await resolved(input))
                : await sendMessage(client, await resolved(input))
          if (sent.id === null)
            throw new GoogleWriteUncertainError(
              new Error('Google did not confirm the sent message'),
            )
          return sent
        },
        () => {
          try {
            draftDelta(threadId, false)
          } catch {
            return
          }
        },
      )
    },

    saveDraft(input) {
      const { draftId, threadId } = input
      return write(
        async () =>
          saveGmailDraft(api(), await resolved(input), {
            draftId,
            threadId,
            replaceAttachments: input.attachments !== undefined,
          }),
        () => draftDelta(threadId, true),
      )
    },

    discardDraft({ draftId, threadId }) {
      return write(
        () => deleteDraft(api(), draftId),
        () => draftDelta(threadId, false),
      )
    },

    async guestSuggestions(overrides, validate, refresh = false) {
      const key = Object.keys(overrides)
        .sort()
        .map((id) => `${id}=${overrides[id] ? 1 : 0}`)
        .join(',')
      const check = () => {
        assertActive()
        validate()
      }
      check()
      if (!refresh && guestCorpus?.key === key && guestCorpus.expires > Date.now()) {
        check()
        return guestCorpus.result
      }
      const request = ++guestRequest
      const result = await readGuestSuggestions(
        api(),
        () => readContacts(api(), check),
        overrides,
        check,
      )
      check()
      if (!result.failed && request === guestRequest)
        guestCorpus = { key, expires: Date.now() + 5 * 60_000, result }
      return result
    },

    async sendAs() {
      assertActive()
      const pending = (aliases ??= listSendAs(api()))
      let result: string[]
      try {
        result = await pending
      } catch (error) {
        if (aliases === pending) aliases = null
        throw error
      }
      assertActive()
      return result
    },

    ensureShape() {
      cache.ensureShape()
    },

    forget() {
      retired = true
      mailReads.clear()
      capturedMetadata.clear()
      addressBook = null
      aliases = null
      guestCorpus = null
      guestRequest += 1
      cache.retire()
    },
  }
}

function agendaKey(window: AgendaWindow, overrides: CalendarOverrides): string {
  const choices = Object.keys(overrides)
    .sort()
    .map((id) => `${id}=${overrides[id]! ? '1' : '0'}`)
    .join(',')
  return `${window.timeMin}|${window.timeMax}|${choices}`
}

function memoryMarkers(): MailMarkerStore {
  const values = new Map<string, Exclude<MarkerValue, null>>()
  let preferences: MailMarkerPreferences = {
    enabledOrder: [...DEFAULT_MAIL_MARKER_PREFERENCES.enabledOrder],
  }
  const queues = new Map<string, Promise<unknown>>()
  return {
    async read(ids) {
      return Object.fromEntries(ids.map((id) => [id, values.get(id) ?? null]))
    },
    async preferences() {
      return { enabledOrder: [...preferences.enabledOrder] }
    },
    async setPreferences(next) {
      preferences = normalizeMailMarkerPreferences(next)
    },
    async set(id, marker) {
      if (marker === null) values.delete(id)
      else values.set(id, marker)
    },
    runExclusive(id, work) {
      const result = (queues.get(id) ?? Promise.resolve()).then(work, work)
      queues.set(
        id,
        result.catch(() => undefined),
      )
      return result
    },
    async purge() {
      values.clear()
    },
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** @public */
export { cacheKey as threadsCacheKey }
