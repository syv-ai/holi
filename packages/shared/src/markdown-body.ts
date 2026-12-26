import diff from 'fast-diff'

interface MarkdownBodyProjection {
  readonly text: string
  replace(nextText: string): string
}

const OPEN_FENCE = /^\ufeff?---(?:\r\n|\n|\r)/

function splitHead(source: string): string {
  const opening = OPEN_FENCE.exec(source)
  if (!opening) return source.startsWith('\ufeff') ? '\ufeff' : ''
  const start = opening[0].length
  let cursor = start
  while (cursor <= source.length) {
    const ending = /\r\n|\r|\n/.exec(source.slice(cursor))
    const end = ending ? cursor + ending.index : source.length
    const line = source.slice(cursor, end)
    const delimiter = ending?.[0] ?? ''
    if (/^---[ \t]*$/.test(line)) return source.slice(0, end + delimiter.length)
    if (!ending) break
    cursor = end + delimiter.length
  }
  throw new Error('Unterminated opening frontmatter fence')
}

function nativeText(text: string): string {
  return text.replace(/\r\n|\r/g, '\n')
}

function replaceBody(rawBody: string, nextText: string, fallbackEnding: string): string {
  if (nextText.includes('\r')) throw new Error('Native Markdown body must use LF line endings')
  const endings = [...rawBody.matchAll(/\r\n|\r|\n/g)].map((match) => match[0])
  const edits = diff(nativeText(rawBody), nextText)
  const pieces: { value: string; inserted: boolean }[] = []
  let endingIndex = 0
  for (const [operation, text] of edits) {
    if (operation === -1) {
      endingIndex += (text.match(/\n/g) ?? []).length
      continue
    }
    const lines = text.split('\n')
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!
      if (line) pieces.push({ value: line, inserted: operation === 1 })
      if (index === lines.length - 1) continue
      let ending = operation === 0 ? endings[endingIndex++]! : fallbackEnding
      const previous = pieces.at(-1)
      if (previous?.value === '\r' && ending === '\n') {
        if (previous.inserted) previous.value = '\n'
        else ending = '\r\n'
      }
      pieces.push({ value: ending, inserted: operation === 1 })
    }
  }
  return pieces.map(({ value }) => value).join('')
}

export function markdownBody(
  source: string,
  scope: 'body' | 'source' = 'body',
): MarkdownBodyProjection {
  const head = scope === 'body' ? splitHead(source) : source.startsWith('\ufeff') ? '\ufeff' : ''
  const rawBody = source.slice(head.length)
  const text = nativeText(rawBody)
  const ending = /\r\n|\r|\n/.exec(source)?.[0] ?? '\n'
  return Object.freeze({
    text,
    replace(nextText: string) {
      const separator = nextText && head.length > 1 && !/[\r\n]$/.test(head) ? ending : ''
      return head + separator + replaceBody(rawBody, nextText, ending)
    },
  })
}
