import { createHash } from 'node:crypto'
import {
  ProviderSyncError,
  type ProviderRegistration,
  type ProviderRequest,
  type ProviderValue,
} from '../../../main/plugin-api'
import { CarddavError, type createCarddavClient } from './carddav-client'
import { addressBookId, carddavSync, type CarddavSnapshot } from './carddav-sync'
import { readVCard } from './carddav-vcard'

type CarddavClient = ReturnType<typeof createCarddavClient>

type Scope = { vault: string; provider: string; account: string }
type Binding = { bindingId: string; resources: Record<string, string[]> }

export function carddavOperations(input: {
  scope: Scope
  binding: Binding
  client: CarddavClient
  ctx: Pick<
    import('../../../main/plugin-api').PluginCtx,
    'providerSyncRead' | 'refreshProviderSync'
  >
  revoke?: () => Promise<void>
  current?: () => Promise<boolean>
}): ProviderRegistration<'contacts'>['operations'] {
  const selected = (href: string) => {
    const resources = input.binding.resources.contacts
    return !resources?.length || resources.includes(href) || resources.includes(addressBookId(href))
  }
  const snapshot = async (signal: AbortSignal) => {
    let refreshFailure: unknown
    const state = (await input.ctx.refreshProviderSync(
      { kind: 'contacts', account: input.scope.account, bindingId: input.binding.bindingId },
      carddavSync({
        client: input.client,
        selected: input.binding.resources.contacts ?? [],
        onFailure: (error) => {
          refreshFailure = error
        },
      }),
      signal,
    )) as CarddavSnapshot | null
    if (!state) {
      if (refreshFailure instanceof CarddavError) throw refreshFailure
      throw new CarddavError('unavailable')
    }
    return state
  }
  const operation = <K extends 'contacts' | 'addressBooks'>(
    run: (
      request: ProviderRequest<'contacts', K>,
      signal: AbortSignal,
    ) => Promise<ProviderValue<'contacts', K>>,
  ): NonNullable<ProviderRegistration<'contacts'>['operations'][K]> =>
    (async (request, signal) => {
      try {
        signal.throwIfAborted()
        if (input.current && !(await input.current())) throw new CarddavError('unavailable')
        signal.throwIfAborted()
        const value = await run(request as ProviderRequest<'contacts', K>, signal)
        signal.throwIfAborted()
        if (input.current && !(await input.current())) throw new CarddavError('unavailable')
        signal.throwIfAborted()
        return { ok: true, value }
      } catch (error) {
        const failure =
          error instanceof CarddavError
            ? error
            : error instanceof ProviderSyncError
              ? new CarddavError(error.error.code, error.error.retryAfterMs)
              : new CarddavError('offline')
        if (failure.code === 'revoked') await input.revoke?.()
        return {
          ok: false,
          error: {
            code: failure.code,
            message: failure.message,
            ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
          },
        }
      }
    }) as NonNullable<ProviderRegistration<'contacts'>['operations'][K]>
  return {
    addressBooks: operation<'addressBooks'>(async (_request, signal) =>
      (await input.client.collections(signal))
        .filter((book) => selected(book.href))
        .map((book) => addressBookId(book.href)),
    ),
    contacts: operation<'contacts'>(
      async ({ addressBookId: bookId, cursor, limit = 250 }, signal) => {
        if (!Number.isSafeInteger(limit) || limit < 1) throw new CarddavError('invalid-input')
        const state = await snapshot(signal)
        const matching = Object.entries(state.collections).find(
          ([href]) => selected(href) && addressBookId(href) === bookId,
        )
        if (!matching) throw new CarddavError('not-found')
        const [, collection] = matching
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([input.scope, bookId, collection]))
          .digest('base64url')
        let offset = 0
        if (cursor) {
          try {
            const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown
            if (
              !Array.isArray(parsed) ||
              parsed.length !== 3 ||
              parsed[0] !== bookId ||
              parsed[1] !== fingerprint ||
              !Number.isSafeInteger(parsed[2]) ||
              parsed[2] < 0
            )
              throw new Error()
            offset = parsed[2]
          } catch {
            throw new CarddavError('invalid-input')
          }
        }
        const values = Object.entries(collection.contacts).flatMap(([href, card]) => {
          const contact = readVCard(card.vcard, input.scope, bookId, addressBookId(href))
          return contact ? [contact] : []
        })
        const pageLimit = Math.min(limit, 1000)
        const end = offset + pageLimit
        return {
          items: values.slice(offset, end),
          nextCursor:
            end < values.length
              ? Buffer.from(JSON.stringify([bookId, fingerprint, end])).toString('base64url')
              : null,
        }
      },
    ),
  }
}
