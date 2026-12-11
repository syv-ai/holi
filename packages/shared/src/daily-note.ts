const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DAILY_FILENAME_RE = /^\d{2}-\d{2}-\d{4}\.md$/
const DAILY_FRONTMATTER_RE = /^---\s*\n[^]*?\btype:\s*daily-note\b[^]*?\n---/

export function dailyNoteStem(isoDate: string): string {
  const m = ISO_DATE_RE.exec(isoDate)
  if (!m) throw new Error(`daily note: expected an ISO YYYY-MM-DD date, got "${isoDate}"`)
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (mo < 1 || mo > 12 || d < 1 || d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) {
    throw new Error(`daily note: "${isoDate}" is not a real date`)
  }
  return `${m[3]}-${m[2]}-${m[1]}`
}

export function dailyNoteFilename(isoDate: string): string {
  return `${dailyNoteStem(isoDate)}.md`
}

export function buildDailyNoteContent(isoDate: string): string {
  return `---\ntype: daily-note\ndate: ${isoDate}\n---\n\n# ${dailyNoteStem(isoDate)}\n\n`
}

export function isDailyNoteFilename(name: string): boolean {
  return DAILY_FILENAME_RE.test(name)
}

export function isDailyNote(content: string): boolean {
  return DAILY_FRONTMATTER_RE.test(content)
}

function splitFrontmatter(text: string): { yaml: string; body: string } | null {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('---')) return null
  const afterOpen = trimmed.slice(3).replace(/^[\r\n]+/, '')
  const end = afterOpen.indexOf('\n---')
  if (end === -1) return null
  return { yaml: afterOpen.slice(0, end), body: afterOpen.slice(end + 4) }
}

export function isUntouchedDailyNote(text: string, stem: string): boolean {
  const split = splitFrontmatter(text)
  if (!split) return false
  const body = split.body.trim()
  return body === '' || body === `# ${stem}`
}
