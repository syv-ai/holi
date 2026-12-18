import type { GoogleApi } from './api'
import type { MailAddress } from './gmail-headers'

const BASE = 'https://people.googleapis.com/v1'

const FIELDS = 'names,emailAddresses'

const PAGE_SIZE = '1000'
const PAGE_CAP = 2

interface RawPerson {
  names?: { displayName?: string }[]
  emailAddresses?: { value?: string }[]
}

export interface ContactsResult {
  people: MailAddress[]
  failed: boolean
  limited: boolean
}

export async function readContacts(api: GoogleApi, validate?: () => void): Promise<ContactsResult> {
  let failed = false
  let limited = false
  const all: RawPerson[][] = []
  for (const [url, key, fieldsParam] of [
    [`${BASE}/people/me/connections`, 'connections', 'personFields'],
    [`${BASE}/otherContacts`, 'otherContacts', 'readMask'],
  ] as const) {
    const rows: RawPerson[] = []
    let pageToken: string | undefined
    try {
      for (let i = 0; i < PAGE_CAP; i++) {
        validate?.()
        const page = await api.get<{
          connections?: RawPerson[]
          otherContacts?: RawPerson[]
          nextPageToken?: string
        }>(url, { [fieldsParam]: FIELDS, pageSize: PAGE_SIZE, pageToken }, async () => validate?.())
        validate?.()
        rows.push(...(page[key] ?? []))
        pageToken = page.nextPageToken
        if (!pageToken) break
        if (i === PAGE_CAP - 1) limited = true
      }
    } catch {
      validate?.()
      failed = true
    }
    all.push(rows)
  }
  const byEmail = new Map<string, MailAddress>()
  for (const raw of all.flat()) {
    const email = raw.emailAddresses?.[0]?.value?.trim().toLowerCase()
    if (!email) continue
    if (!byEmail.has(email))
      byEmail.set(email, { name: raw.names?.[0]?.displayName?.trim() || email, email })
  }
  return { people: [...byEmail.values()], failed, limited }
}

export async function listContacts(api: GoogleApi): Promise<MailAddress[]> {
  return (await readContacts(api)).people
}
