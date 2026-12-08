/**
 * Whom to write to about a chase (docs/features/radar.md, What the person
 * touches): a follow-up or waiting item names who it waits on in words ("the
 * Syddjurs admin", "Adam"), and the person's own mail says which address
 * that is. Here: the words worth searching for, and the address the mail
 * found that answers to them best. Pure; main does the searching.
 */
import type { Item } from './rank'

/** An address seen in the person's mail: how often, and when last. */
export interface Seen {
  name: string
  email: string
  /** Messages it was on. An address-book entry never mailed is 0. */
  n: number
  /** Its newest message, ISO, or '' for none. */
  last: string
}

/** Words that say what someone is, not who, and the machines a step can
 *  wait on (a build, a bot, a repository): never searched for. */
const NOT_WHO = new Set([
  'the',
  'and',
  'for',
  'from',
  'with',
  'admin',
  'admins',
  'administrator',
  'team',
  'people',
  'person',
  'someone',
  'somebody',
  'them',
  'they',
  'agent',
  'customer',
  'client',
  'support',
  'contact',
  'boss',
  'manager',
  'den',
  'det',
  'til',
  'fra',
  'hos',
  'kunden',
  'kunde',
  'chefen',
  'github',
  'gitlab',
  'repo',
  'repository',
  'build',
  'pipeline',
  'bot',
  'vercel',
])

/** The words of a `who` worth searching mail for, lowercased: names and
 *  places, not roles. "the Syddjurs admin" is `syddjurs`. */
export function whoWords(who: string): string[] {
  const words = who
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !NOT_WHO.has(w))
  return [...new Set(words)].slice(0, 4)
}

/** Whom a chase item would be written to: the words of its `who`, when it
 *  is someone else's turn and Radar has no place of its own to open it.
 *  Mail's own follow-ups open on their thread instead. */
export function chaseWho(item: Pick<Item, 'kind' | 'stance' | 'who' | 'source'>): string | null {
  if (item.who === undefined || item.source === 'mail') return null
  if (item.kind !== 'follow-up' && item.stance !== 'waiting') return null
  return whoWords(item.who).length === 0 ? null : item.who
}

/** An address no person reads: never the one to chase. */
const MACHINE = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster)@/i

const matches = (s: Seen, word: string): boolean =>
  s.name.toLowerCase().includes(word) || s.email.toLowerCase().includes(word)

/** The address that answers to the words best: the one matching most of
 *  them (at least half), then the one mailed most, then most lately. */
export function bestContact(words: readonly string[], seen: readonly Seen[]): Seen | null {
  if (words.length === 0) return null
  let best: { s: Seen; hits: number } | null = null
  for (const s of seen) {
    if (!s.email.includes('@') || MACHINE.test(s.email)) continue
    const hits = words.filter((w) => matches(s, w)).length
    if (hits * 2 < words.length || hits === 0) continue
    if (
      best === null ||
      hits > best.hits ||
      (hits === best.hits &&
        (s.n > best.s.n || (s.n === best.s.n && s.last.localeCompare(best.s.last) > 0)))
    ) {
      best = { s, hits }
    }
  }
  return best?.s ?? null
}

/** Gmail's search for mail to, from or copied to every word. */
export const contactQuery = (words: readonly string[]): string =>
  words.map((w) => `{to:${w} from:${w} cc:${w}}`).join(' ')

/** A new message to `to` in the system's mail app. */
export const mailtoTarget = (to: { email: string }): string =>
  `mailto:${encodeURIComponent(to.email)}`

/** The system's Mail on one message, by its RFC-822 Message-ID
 *  (`message://%3C…%3E`): it opens the message with its conversation. */
export const mailMessageUrl = (messageId: string): string =>
  `message://${encodeURIComponent(`<${messageId.replace(/^<|>$/g, '')}>`)}`
