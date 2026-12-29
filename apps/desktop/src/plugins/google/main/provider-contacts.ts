import type { ProviderRegistration } from '../../../main/plugin-api'
import { googleOperation, type GoogleProvider } from './provider'

const PEOPLE = 'https://people.googleapis.com/v1'

interface Person {
  resourceName?: string
  names?: { displayName?: string }[]
  emailAddresses?: { value?: string; type?: string }[]
  phoneNumbers?: { value?: string }[]
}

export function contactsOperations(
  provider: GoogleProvider,
): ProviderRegistration<'contacts'>['operations'] {
  return {
    addressBooks: googleOperation(provider, async () => ['contacts', 'otherContacts']),
    contacts: googleOperation(provider, async (api, request) => {
      const address =
        request.addressBookId === 'otherContacts' ? 'otherContacts' : 'people/me/connections'
      const field = address === 'otherContacts' ? 'readMask' : 'personFields'
      const rows: Person[] = []
      let pageToken = request.cursor
      const limit = Math.max(1, Math.min(request.limit ?? 100, 1000))
      for (let pages = 0; pages < 100; pages++) {
        const page = await api.get<{
          connections?: Person[]
          otherContacts?: Person[]
          nextPageToken?: string
        }>(`${PEOPLE}/${address}`, {
          [field]: 'names,emailAddresses,phoneNumbers',
          pageSize: String(limit),
          pageToken,
        })
        rows.push(...(page.connections ?? page.otherContacts ?? []))
        pageToken = page.nextPageToken
        if (!pageToken || rows.length >= limit) break
      }
      const items = rows.slice(0, limit).flatMap((person) => {
        const addresses = (person.emailAddresses ?? []).flatMap((entry) => {
          const email = entry.value?.trim()
          return email ? [{ address: email, ...(entry.type ? { name: entry.type } : {}) }] : []
        })
        if (!person.resourceName || addresses.length === 0) return []
        return [
          {
            ...provider.scope,
            id: person.resourceName,
            parentId: request.addressBookId,
            name: person.names?.[0]?.displayName?.trim() || addresses[0]!.address,
            addresses,
            ...(person.phoneNumbers?.length
              ? { phoneNumbers: person.phoneNumbers.flatMap(({ value }) => (value ? [value] : [])) }
              : {}),
          },
        ]
      })
      return { items, nextCursor: pageToken ?? null }
    }),
  }
}
