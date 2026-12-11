const KEY = 'holi.reader.epubPositions'

const MAX_BOOKS = 200

type Positions = Record<string, string>

function load(): Positions {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return parsed !== null && typeof parsed === 'object' ? (parsed as Positions) : {}
  } catch {
    return {}
  }
}

const bookKey = (remote: string, path: string) => `${remote}\n${path}`

export function readPosition(remote: string, path: string): string | undefined {
  const cfi = load()[bookKey(remote, path)]
  return typeof cfi === 'string' ? cfi : undefined
}

export function savePosition(remote: string, path: string, cfi: string): void {
  const positions = load()
  const key = bookKey(remote, path)
  delete positions[key]
  positions[key] = cfi
  const keys = Object.keys(positions)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_BOOKS))) delete positions[old]
  store(positions)
}

export function forgetPosition(remote: string, path: string): void {
  const positions = load()
  delete positions[bookKey(remote, path)]
  store(positions)
}

function store(positions: Positions): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(positions))
  } catch {}
}
