/**
 * Where a markdown file's YAML frontmatter ends and its body begins.
 *
 * One splitter for every reader (tasks, memory, notes, the editor's hidden
 * region, PDF fields) so they all agree on where the block ends. It only finds
 * the fence; parsing the YAML inside is the caller's business.
 */

/** A `---` fence that opens and never closes. */
export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FrontmatterError'
  }
}

/** `yaml: null` means the file had no frontmatter fence at all, so its body is
 * the whole file. Throws `FrontmatterError` for a fence that is never closed. */
export function splitFrontmatter(text: string): { yaml: string | null; body: string } {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return { yaml: null, body: normalized.trim() }

  const end = normalized.indexOf('\n---', 3)
  if (end === -1) {
    throw new FrontmatterError('unterminated YAML frontmatter: no closing `---`')
  }
  const yaml = normalized.slice(4, end + 1)
  const afterFence = normalized.indexOf('\n', end + 1)
  const body = afterFence === -1 ? '' : normalized.slice(afterFence + 1)
  return { yaml: yaml.trim() === '' ? null : yaml, body: body.trim() }
}

/*
 * A document's head: the editor's name for the frontmatter fence and the blank
 * lines after it, everything before the body, kept verbatim while the body
 * goes through the rich-text editor (`splitDocument` in the renderer). The
 * frontmatter block edits the YAML inside it and nothing else.
 */

/** The YAML between a head's fences, `''` for an empty block (`---` then
 *  `---`), or `null` for a document with no head. */
export function headYaml(head: string): string | null {
  if (!head.startsWith('---\n')) return null
  const close = head.indexOf('\n---', 3)
  if (close === -1) return null
  return head.slice(4, close + 1)
}

/**
 * The head with its YAML replaced. Only the YAML changes: the fences are
 * rebuilt and whatever followed the closing one (the blank lines before the
 * body) is kept. A document with no head gains one, and a blank line before
 * its body, only when there is YAML to put in it, so clearing a value never
 * leaves empty fences nobody typed; a block that was there stays, even empty.
 */
export function withHeadYaml(head: string, yaml: string): string {
  const inner = yaml === '' || yaml.endsWith('\n') ? yaml : `${yaml}\n`
  const old = headYaml(head)
  if (old === null) return inner === '' ? head : `---\n${inner}---\n\n`
  return `---\n${inner}${head.slice(4 + old.length)}`
}
