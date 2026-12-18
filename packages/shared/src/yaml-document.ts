import {
  parseDocument,
  isMap,
  isScalar,
  Scalar,
  type Document,
  type Node,
  type YAMLMap,
} from 'yaml'

export type CommentFor = (path: readonly string[]) => string | undefined

function annotate(map: YAMLMap, commentFor: CommentFor, path: readonly string[]): void {
  for (const pair of map.items) {
    if (!isScalar(pair.key)) {
      const raw: unknown = pair.key
      if (typeof raw !== 'string' && typeof raw !== 'number') continue
      pair.key = new Scalar(String(raw))
    }
    const key = pair.key as Scalar
    const here = [...path, String(key.value)]
    if (key.commentBefore == null) {
      const comment = commentFor(here)
      if (comment !== undefined) {
        key.commentBefore = comment
          .split('\n')
          .map((line) => ` ${line}`)
          .join('\n')
      }
    }
    const value = pair.value as Node | null
    if (isMap(value)) {
      value.flow = false
      annotate(value, commentFor, here)
    }
  }
}

export function readYamlMapping(text: string): Record<string, unknown> | null {
  const doc = parseDocument(text)
  if (doc.errors.length === 0 && doc.contents === null) return {}
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null
  try {
    const value: unknown = doc.toJS()
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    JSON.stringify(value)
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

export function yamlParses(text: string): boolean {
  return parseDocument(text).errors.length === 0
}

export function editYamlMapping(existing: string, changes: Record<string, unknown>): string {
  const doc: Document<Node, false> = parseDocument(existing)
  if (doc.errors.length === 0 && doc.contents === null) doc.contents = doc.createNode({})
  if (doc.errors.length > 0 || !isMap(doc.contents)) return existing
  doc.contents.flow = false

  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) doc.delete(key)
    else doc.set(key, doc.createNode(value))
  }

  if (doc.contents.items.length === 0) return ''
  return doc.toString({ lineWidth: 0 })
}

export function mergeYamlDocument(
  existing: string | null,
  values: Record<string, unknown>,
  commentFor: CommentFor = () => undefined,
): string {
  const doc: Document<Node, false> = parseDocument(existing ?? '')

  if (doc.contents === null) doc.contents = doc.createNode({}) as YAMLMap

  if (doc.errors.length > 0 || !isMap(doc.contents)) {
    return mergeYamlDocument(null, values, commentFor)
  }
  doc.contents.flow = false

  for (const [key, value] of Object.entries(values)) {
    doc.set(key, doc.createNode(value))
  }
  annotate(doc.contents, commentFor, [])

  return doc.toString({ lineWidth: 0 })
}
