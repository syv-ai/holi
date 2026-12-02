/**
 * The checkboxes in a note's text (`- [ ] call Anna`): the open ones, and
 * ticking one. The editors draw them; this is the same rule for code that has
 * only the text (Radar, which lists a note's open boxes as work).
 *
 * A box inside a fenced code block or the frontmatter is not one. A box is
 * found again by its text and how many boxes with that text come before it,
 * never by its line, which moves whenever the note above it changes.
 */

export interface Checkbox {
  /** The text after the box, trimmed. */
  text: string
  /** 1-based line. */
  line: number
  /** How many earlier open boxes have this exact text: 0 for the first. */
  occurrence: number
}

const BOX = /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s+)(.*)$/
const FENCE = /^\s{0,3}(`{3,}|~{3,})/

/** Each line of `text`, with whether it is prose a box may be on. */
function proseLines(text: string): { line: string; prose: boolean }[] {
  const lines = text.split('\n')
  const out: { line: string; prose: boolean }[] = []
  let i = 0
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, n) => n > 0 && l.trim() === '---')
    if (end > 0) {
      for (; i <= end; i++) out.push({ line: lines[i]!, prose: false })
    }
  }
  let fence: string | null = null
  for (; i < lines.length; i++) {
    const line = lines[i]!
    const m = FENCE.exec(line)
    if (fence === null && m !== null) {
      fence = m[1]![0]!
      out.push({ line, prose: false })
      continue
    }
    if (fence !== null) {
      if (m !== null && m[1]![0] === fence) fence = null
      out.push({ line, prose: false })
      continue
    }
    out.push({ line, prose: true })
  }
  return out
}

/** The open boxes in `text`, in order. */
export function openCheckboxes(text: string): Checkbox[] {
  const seen = new Map<string, number>()
  const out: Checkbox[] = []
  proseLines(text).forEach(({ line, prose }, n) => {
    if (!prose) return
    const m = BOX.exec(line)
    if (m === null || m[2] !== ' ') return
    const body = m[4]!.trim()
    if (body === '') return
    const occurrence = seen.get(body) ?? 0
    seen.set(body, occurrence + 1)
    out.push({ text: body, line: n + 1, occurrence })
  })
  return out
}

/** `text` with the open box `box` ticked, or null when it is not there (it
 *  was ticked, edited or removed since it was read). */
export function tickCheckbox(
  text: string,
  box: Pick<Checkbox, 'text' | 'occurrence'>,
): string | null {
  let seen = 0
  const lines = proseLines(text)
  for (let n = 0; n < lines.length; n++) {
    const { line, prose } = lines[n]!
    if (!prose) continue
    const m = BOX.exec(line)
    if (m === null || m[2] !== ' ' || m[4]!.trim() !== box.text) continue
    if (seen++ !== box.occurrence) continue
    const all = text.split('\n')
    all[n] = `${m[1]}x${m[3]}${m[4]}`
    return all.join('\n')
  }
  return null
}
