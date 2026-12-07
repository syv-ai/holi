/**
 * A vault's Google data: the one place caching is decided.
 *
 * Every door reads and writes through here (`capabilities.ts`): the views,
 * an app and the agent. Nothing it answers is stale: ordinary mail lists are
 * brought up to date by a delta, explicit searches are fetched fresh, and the
 * agenda is always fetched. A write calls
 * Google first and then moves the cache, so a thread the agent archived
 * leaves the list the view paints from at the same moment it leaves Gmail.
 *
 * The two surfaces are cached differently because the APIs differ:
 *
 * - **Mail** goes through `syncThreads`: ordinary lists use a cached
 *   `history.list` delta; explicit Gmail searches fetch a fresh first page so
 *   their results and pagination token stay current.
 * - **Calendar** gets a cache for *paint*, and always refetches. Google's
 *   `syncToken` cannot be combined with `timeMin`/`timeMax`, so an incremental
 *   agenda would mean mirroring every event at every date to serve a 7-day
 *   view. `cachedAgenda` is what the panel paints while `agenda` is in flight.
 */
import { GoogleApiError, type GoogleApi } from './api'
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
import { listContacts } from './people'
import { threadHasStarredMessage } from './gmail'
import {
  isMailMarker,
  validateBatch,
  validateThreadId,
  type MailMarkerStore,
  type MarkerValue,
} from './markers'

export interface GoogleData {
  /** The agenda, fetched and then cached for the next launch's first paint. */
  agenda(window: AgendaWindow, overrides: CalendarOverrides): Promise<CalendarEvent[]>
  /** The agenda, fetched and not cached: for a background look no view
   *  paints, whose window moves with the clock and would only pile up rows. */
  fetchAgenda(window: AgendaWindow, overrides: CalendarOverrides): Promise<CalendarEvent[]>
  /** The last agenda for this exact question, or `null`. Never a request. */
  cachedAgenda(window: AgendaWindow, overrides: CalendarOverrides): CalendarEvent[] | null
  /** Ordinary lists use a delta; CLI reads can request an independent fresh page. */
  threads(options: ListThreadsOptions, context?: MailListRead): Promise<MailPage>
  mailListDetails(
    ids: readonly string[],
    assertCurrent?: () => void | Promise<void>,
  ): Promise<Partial<MailThreadSummary>[]>
  /**
   * The address book, fetched **once per connected account**.
   *
   * In memory rather than on disk, and single-flighted: the renderer asks on
   * every Mail mount, and each ask costs up to four People requests
   * against a rate-limited API. Cleared on disconnect.
   */
  contacts(): Promise<MailAddress[]>
  guestSuggestions(
    overrides: CalendarOverrides,
    assertCurrent: () => void,
    refresh?: boolean,
  ): Promise<GuestSuggestionsResult>
  /**
   * The label writes. Each calls Google **first** and touches the cache
   * only once Google has agreed: see the note above `write`.
   */
  setRead(id: string, read: boolean): Promise<void>
  setStarred(id: string, starred: boolean, validate?: () => Promise<void>): Promise<void>
  /** Local-only marker snapshot for UI display; never reads Gmail. */
  mailMarkerAnnotations(
    ids: readonly string[],
    validate?: () => Promise<void>,
  ): Promise<Record<string, MarkerValue>>
  /** Legacy verified marker reads, retained for compatibility. */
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
  archive(id: string): Promise<void>
  trash(id: string): Promise<void>
  /**
   * The inverses, for the view's Undo. Nothing is put back into the cache:
   * `INBOX` added and `TRASH` removed both come back through `history.list`,
   * so the next list read finds the thread where it was.
   */
  unarchive(id: string): Promise<void>
  untrash(id: string): Promise<void>
  /**
   * The composer's writes, on the same Google-first ordering.
   *
   * A sent *message* is not a label delta, but a draft appearing and
   * disappearing **is** one, which lets the thread's *Continue draft* chip
   * arrive and leave without a refetch.
   */
  sendMail(input: ComposeWrite): Promise<{ id: string | null }>
  saveDraft(input: ComposeWrite): Promise<{ id: string | null }>
  discardDraft(input: { draftId: string; threadId?: string }): Promise<void>
  /**
   * Every address this account may send from, memoized like `contacts()`.
   * Needed by reply-all, which has to exclude every alias and not merely the
   * connected address.
   */
  sendAs(): Promise<string[]>
  /** Wipe if the cached row shape predates this release. Call before first use.
   *  One `GoogleData` serves one account, so its file and memos are that
   *  account's by construction rather than by a check. */
  ensureShape(): void
  /** Disconnect. Leaves no file on disk. */
  forget(): void
}

/**
 * One shape for send and save, because the composer treats them as one act:
 * `draftId` present means an existing draft, `threadId` present means it
 * belongs to a conversation, and either may be absent.
 */
export interface ComposeWrite {
  mail: OutgoingMail
  draftId?: string
  threadId?: string
  /**
   * Forward the attachments of this message.
   *
   * A message id rather than the files themselves: main fetches the bytes and
   * hands them to `buildRfc822`, so nothing base64 crosses the IPC seam.
   */
  forwardOf?: { messageId: string }
}

export interface GoogleDataDeps {
  /** Built per call: a held client outlives a disconnect. */
  api: () => GoogleApi
  cache: GoogleCache
  markers?: MailMarkerStore
}

export function createGoogleData({
  api,
  cache,
  markers = memoryMarkers(),
}: GoogleDataDeps): GoogleData {
  /** The in-flight or settled address book. A promise rather than a value, so
   *  two mounts racing produce one request. `listContacts` never rejects, so
   *  this can never latch a failure. */
  let addressBook: Promise<MailAddress[]> | null = null
  /**
   * The send-as aliases, held the same way. Unlike `listContacts`, `listSendAs`
   * *can* reject (a missing scope is a 403), and a memoised rejection would
   * keep every reply-all copying the user on their own messages. So a failure
   * clears the memo.
   */
  let aliases: Promise<string[]> | null = null

  /**
   * The most recently forwarded message's bytes, held so the autosave does not
   * fetch them again every two seconds.
   *
   * **One slot, not a map.** A composer forwards exactly one message, and the
   * bytes are the largest thing in this module. A rejection is never latched,
   * same rule as `aliases`.
   */
  let forwarded: { messageId: string; bytes: Promise<MailPart[]> } | null = null
  const mailReads = new Map<string, { signature: string; pending: Promise<MailPage> }>()
  const capturedMetadata = new Map<string, ThreadMetadata>()
  let retired = false
  let guestCorpus: { key: string; expires: number; result: GuestSuggestionsResult } | null = null
  let guestPending: { key: string; promise: Promise<GuestSuggestionsResult> } | null = null
  const assertActive = () => {
    if (retired) throw new Error('that Google account is no longer connected')
  }

  /**
   * The mail, with a forwarded message's attachments fetched and attached.
   *
   * The fetch is memoised because autosave rebuilds the whole message on every
   * 2s of idle typing; without it a 20MB forward is re-downloaded per pause.
   * The bytes cannot change while the source message id does not.
   */
  const resolved = async (input: ComposeWrite): Promise<OutgoingMail> => {
    if (input.forwardOf === undefined) return input.mail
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
    // An empty list stays absent, so forwarding a message with nothing attached
    // takes the multipart/alternative path rather than building an empty
    // multipart/mixed, which displays as a mysteriously missing attachment.
    if (attachments.length === 0) return input.mail
    return { ...input.mail, attachments }
  }

  /** `DRAFT` is one of the four patchable labels, so a draft arriving or
   *  leaving is expressible as a delta on the cached thread. */
  const draftDelta = (threadId: string | undefined, present: boolean): void => {
    if (threadId === undefined) return
    cache.patchThread(threadId, {
      added: present ? ['DRAFT'] : [],
      removed: present ? [] : ['DRAFT'],
    })
  }

  /** Google first, then cache only while this grant still owns it. Once a
   * send has succeeded, retirement must not turn its receipt into a failure. */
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

  const setStarred = (id: string, starred: boolean, validate?: () => Promise<void>) => {
    validateThreadId(id)
    return markers.runExclusive(id, async () => {
      assertActive()
      await validate?.()
      const prior = await markers.read([id], validate)
      assertActive()
      await validate?.()
      assertActive()
      const next = starred ? (prior[id] ?? 'yellow-star') : null
      await setThreadStarred(api(), id, starred, () => validateRequest(validate))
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

    async fetchAgenda(window, overrides) {
      assertActive()
      const events = await listAgenda(api(), window, { overrides })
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
          // Send-as is optional for listing mail, even when its own scope is
          // unavailable. Use unknown recipients, not a guessed identity.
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
      // One queue per pending-list key, not per snapshot identity or page
      // token. Coalesce only at its tail: a reset is an ordering barrier.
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

    setRead(id, read) {
      return write(
        () => setThreadRead(api(), id, read),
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

    archive(id) {
      // Dropped from every cached list, including a search that might still
      // legitimately match it. That over-reach is deliberate and self-healing:
      // the next `syncThreads` refetches, and this is a cache, not a mirror.
      return write(
        () => archiveThread(api(), id),
        () => cache.dropThread(id),
      )
    },

    trash(id) {
      return write(
        () => trashThread(api(), id),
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

    sendMail(input) {
      const { draftId, threadId } = input
      return write(
        async () => {
          // A draft is sent through `drafts.send` so Gmail removes it
          // atomically; anything else would leave an orphan draft behind a
          // message the user has already sent.
          if (draftId !== undefined) return await sendDraft(api(), draftId)
          const mail = await resolved(input)
          if (threadId !== undefined) return await sendInThread(api(), threadId, mail)
          return await sendMessage(api(), mail)
        },
        // Whatever the route, the thread no longer has an unsent draft in it.
        () => draftDelta(threadId, false),
      )
    },

    saveDraft(input) {
      const { draftId, threadId } = input
      return write(
        async () => saveGmailDraft(api(), await resolved(input), { draftId, threadId }),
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
      if (!refresh && guestPending?.key === key) {
        const result = await guestPending.promise
        check()
        return result
      }
      const promise = readGuestSuggestions(api(), () => this.contacts(), overrides, check)
      const pending = { key, promise }
      guestPending = pending
      try {
        const result = await promise
        check()
        guestCorpus = { key, expires: Date.now() + 5 * 60_000, result }
        return result
      } finally {
        if (guestPending === pending) guestPending = null
      }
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
      guestPending = null
      cache.retire()
    },
  }
}

/**
 * Which agenda a cached list is.
 *
 * The window **and** the calendar choices: showing yesterday's events, or a
 * colleague's calendar the user has since switched off, would both be a cache
 * answering a question it was not asked.
 *
 * Keyed on the *overrides* rather than the resolved calendar ids on purpose:
 * resolving ids costs a request, and the key must be computable offline.
 */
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

/** @public exported for its test */
export { cacheKey as threadsCacheKey }
