/**
 * The address book: what `@`-completion completes from.
 *
 * **Two collections, and reading only the first is the mistake to avoid.**
 * `people/me/connections` is the contacts a user has explicitly *saved*, which
 * for a Workspace account is frequently almost nobody. `otherContacts` is the
 * set Google auto-collects from correspondence: everyone actually written to.
 *
 * **The two collections are not the same API wearing two URLs:**
 *
 * - `connections.list` takes `personFields`; `otherContacts.list` takes
 *   **`readMask`**, and rejects the request outright without it.
 * - `connections.list` is covered by `contacts.readonly`; `otherContacts.list`
 *   needs its own **`contacts.other.readonly`** (see `GOOGLE_SCOPES`).
 *
 * Both failures are 4xx and are swallowed by the `[]` policy below, so a test
 * fake must check the params, not just the URL (see `google-people`).
 *
 * **Never throws.** A refusal, a cold API, a timeout: all answer `[]`, because
 * completion is a convenience: without it the composer still takes any
 * address typed in full.
 */
import type { GoogleApi } from './api'
import type { MailAddress } from './gmail-headers'

const BASE = 'https://people.googleapis.com/v1'

/** The only two fields a completion row shows. Asking for everything would page
 *  a great deal of data to render two strings. */
const FIELDS = 'names,emailAddresses'

/**
 * How many contacts to page, and how many pages.
 *
 * 1000 is the maximum both collections accept. **Two pages, not ten:** this is
 * a completion corpus, not a sync, and `getAll`'s default cap of ten would let
 * one dropdown cost twenty requests against a rate-limited API.
 */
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
