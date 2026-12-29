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
  books: string[] = ['contacts', 'otherContacts'],
): ProviderRegistration<'contacts'>['operations'] {
  const grantedBooks: string[] = books.filter(
    (book) => book === 'contacts' || book === 'otherContacts',
  )
  return {
    addressBooks: googleOperation(provider, async () => grantedBooks),
    contacts: googleOperation(provider, async (api, request) => {
      if (!grantedBooks.includes(request.addressBookId))
        throw new Error('This address book is not available.')
      const address =
        request.addressBookId === 'otherContacts' ? 'otherContacts' : 'people/me/connections'
      const field = address === 'otherContacts' ? 'readMask' : 'personFields'
      const limit = Math.max(1, Math.min(request.limit ?? 100, 1000))
      const page = await api.get<{
        connections?: Person[]
        otherContacts?: Person[]
        nextPageToken?: string
      }>(`${PEOPLE}/${address}`, {
        [field]: 'names,emailAddresses,phoneNumbers',
        pageSize: String(limit),
        pageToken: request.cursor,
      })
      const items = (page.connections ?? page.otherContacts ?? []).flatMap((person) => {
        const addresses = (person.emailAddresses ?? []).flatMap((entry) => {
          const email = entry.value?.trim()
          return email ? [{ address: email }] : []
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
      return { items, nextCursor: page.nextPageToken ?? null }
    }),
  }
}
