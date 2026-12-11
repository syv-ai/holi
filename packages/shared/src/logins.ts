export function normalizeLogin(raw: string): string {
  return raw.trim().replace(/^@+/, '').trim()
}

export function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

export function hasLogin(logins: readonly string[], login: string): boolean {
  return logins.some((l) => sameLogin(l, login))
}

export function cleanLogins(raw: Iterable<string>): string[] {
  const out: string[] = []
  for (const entry of raw) {
    const login = normalizeLogin(entry)
    if (login !== '' && !hasLogin(out, login)) out.push(login)
  }
  return out
}

export function toggleLogin(logins: readonly string[], login: string): string[] {
  return hasLogin(logins, login) ? logins.filter((l) => !sameLogin(l, login)) : [...logins, login]
}

export function mentionedLogins(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/(?:^|[^\w@./-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g)) {
    out.add(m[1]!.toLowerCase())
  }
  return [...out]
}
