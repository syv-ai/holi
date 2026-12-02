/**
 * The address a chase is written to (`shared/contact.ts`), found in the
 * person's own mail through the Google plugin's capabilities, as the mail
 * source reads it: the threads to, from or copied to the words of who it
 * waits on, the addresses on their messages counted, and the address book
 * beside them for someone never mailed. Asked when the person presses Write,
 * never on a sweep.
 */
import { bestContact, contactQuery, whoWords, type Seen } from '../shared/contact'
import type { CallCapability } from './collectors/google'

/** Threads whose messages are read for addresses, newest first. */
const THREADS_READ = 6

interface Address {
  name: string
  email: string
}

interface Page {
  threads: { id: string }[]
}

interface Thread {
  messages: { from: Address; to?: Address[]; cc?: Address[]; date: string }[]
}

export function contactFinder(call: CallCapability): (who: string) => Promise<Seen | null> {
  return async (who) => {
    const words = whoWords(who)
    if (words.length === 0) return null
    const seen = new Map<string, Seen>()
    const add = (a: Address, date: string, n: number) => {
      const key = a.email.toLowerCase()
      if (key === '') return
      const before = seen.get(key)
      seen.set(key, {
        name: before?.name || a.name.trim(),
        email: before?.email ?? a.email,
        n: (before?.n ?? 0) + n,
        last: before === undefined || date.localeCompare(before.last) > 0 ? date : before.last,
      })
    }
    const page = (await call('google.search', { query: contactQuery(words) })) as Page
    const threads = await Promise.all(
      page.threads
        .slice(0, THREADS_READ)
        .map(
          (t) => call('google.thread', { id: t.id }).catch(() => null) as Promise<Thread | null>,
        ),
    )
    for (const t of threads) {
      for (const m of t?.messages ?? []) {
        for (const a of [m.from, ...(m.to ?? []), ...(m.cc ?? [])]) add(a, m.date, 1)
      }
    }
    // The address book never fails: without it, the mail alone answers.
    const book = ((await call('google.contacts', {}).catch(() => [])) ?? []) as Address[]
    for (const a of book) add(a, '', 0)
    return bestContact(words, [...seen.values()])
  }
}
