import commandScore from 'command-score'
import type { MailAddress } from './mail-types'

export function recipientSuggestions(
  people: MailAddress[],
  selected: MailAddress[],
  query: string,
  mode: 'substring' | 'fuzzy' = 'substring',
): MailAddress[] {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return []
  const chosen = new Set(selected.map(({ email }) => email.toLocaleLowerCase()))
  const available = people.filter(({ email }) => !chosen.has(email.toLocaleLowerCase()))
  if (mode === 'substring') {
    return available.filter(
      ({ name, email }) =>
        name.toLocaleLowerCase().includes(needle) || email.toLocaleLowerCase().includes(needle),
    )
  }
  return available
    .map((person, index) => ({
      person,
      index,
      score: Math.max(commandScore(person.name, needle), commandScore(person.email, needle)),
    }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || a.person.email.localeCompare(b.person.email) || a.index - b.index,
    )
    .slice(0, 8)
    .map(({ person }) => person)
}
