import type { ProviderRegistration, ProviderRequest, ProviderValue } from '../../../main/plugin-api'
import { CarddavError, type createCarddavClient } from './carddav-client'
import { addressBookId, carddavSync, type CarddavSnapshot } from './carddav-sync'
import { readVCard } from './carddav-vcard'

export type CarddavClient = ReturnType<typeof createCarddavClient>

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
  current?: () => Promise<boolean>
}): ProviderRegistration<'contacts'>['operations'] {
  const books = async (signal: AbortSignal) => {
    const found = await input.client.collections(signal)
    const selected = input.binding.resources.contacts
    return found.filter(
      (book) =>
        !selected?.length ||
        selected.includes(book.href) ||
        selected.includes(addressBookId(book.href)),
    )
  }
  const snapshot = async (signal: AbortSignal) => {
    const state = (await input.ctx.refreshProviderSync(
      { kind: 'contacts', account: input.scope.account, bindingId: input.binding.bindingId },
      carddavSync({ client: input.client, selected: input.binding.resources.contacts ?? [] }),
      signal,
    )) as CarddavSnapshot | null
    if (!state) throw new CarddavError('unavailable')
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
        const value = await run(request as ProviderRequest<'contacts', K>, signal)
        return { ok: true, value }
      } catch (error) {
        const failure = error instanceof CarddavError ? error : new CarddavError('unavailable')
        return { ok: false, error: { code: failure.code, message: failure.message } }
      }
    }) as NonNullable<ProviderRegistration<'contacts'>['operations'][K]>
  return {
    addressBooks: operation<'addressBooks'>(async (_request, signal) =>
      (await books(signal)).map((book) => addressBookId(book.href)),
    ),
    contacts: operation<'contacts'>(
      async ({ addressBookId: bookId, cursor, limit = 250 }, signal) => {
        const offset = cursor ? Number(cursor) : 0
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1
        )
          throw new CarddavError('invalid-input')
        const book = (await books(signal)).find((item) => addressBookId(item.href) === bookId)
        if (!book) throw new CarddavError('not-found')
        const state = await snapshot(signal)
        const collection = state.collections[book.href]
        if (!collection) throw new CarddavError('unavailable')
        const values = Object.entries(collection.contacts).flatMap(([href, card]) => {
          const contact = readVCard(card.vcard, input.scope, bookId, href)
          return contact ? [contact] : []
        })
        const pageLimit = Math.min(limit, 1000)
        const end = offset + pageLimit
        return {
          items: values.slice(offset, end),
          nextCursor: end < values.length ? String(end) : null,
        }
      },
    ),
  }
}
