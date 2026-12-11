export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FrontmatterError'
  }
}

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

export function headYaml(head: string): string | null {
  if (!head.startsWith('---\n')) return null
  const close = head.indexOf('\n---', 3)
  if (close === -1) return null
  return head.slice(4, close + 1)
}

export function withHeadYaml(head: string, yaml: string): string {
  const inner = yaml === '' || yaml.endsWith('\n') ? yaml : `${yaml}\n`
  const old = headYaml(head)
  if (old === null) return inner === '' ? head : `---\n${inner}---\n\n`
  return `---\n${inner}${head.slice(4 + old.length)}`
}
