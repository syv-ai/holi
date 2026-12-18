export const DATA_DIR = 'data'

export function isAppDataPath(rest: string): boolean {
  return rest.split('/')[0]!.toLowerCase() === DATA_DIR
}

export const APP_LOG_FILE = 'log.local.txt'

export function isAppPrivatePath(rest: string): boolean {
  return isAppDataPath(rest) || rest.toLowerCase() === APP_LOG_FILE
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (!isPlainObject(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, sortKeys(value[k])]),
  )
}

export function formatRecord(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return isPlainObject(value) ? value : null
  } catch {
    return null
  }
}

export function mergeRecordText(
  base: string | null,
  ours: string,
  theirs: string,
): { ok: true; text: string } | { ok: false; reason: string } {
  const b = base === null ? {} : parseObject(base)
  const o = parseObject(ours)
  const t = parseObject(theirs)
  if (b === null || o === null || t === null) return { ok: false, reason: 'not a JSON object' }

  const field = (x: Record<string, unknown>, k: string) => (Object.hasOwn(x, k) ? x[k] : undefined)
  const merged: [string, unknown][] = []
  const conflicts: string[] = []
  const keys = [...new Set([...Object.keys(b), ...Object.keys(o), ...Object.keys(t)])].sort()
  for (const key of keys) {
    const [bv, ov, tv] = [field(b, key), field(o, key), field(t, key)]
    let pick: unknown
    if (sameJson(ov, tv) || sameJson(tv, bv)) pick = ov
    else if (sameJson(ov, bv)) pick = tv
    else {
      conflicts.push(key)
      continue
    }
    if (pick !== undefined) merged.push([key, pick])
  }
  if (conflicts.length > 0) return { ok: false, reason: `both changed: ${conflicts.join(', ')}` }
  return { ok: true, text: formatRecord(Object.fromEntries(merged)) }
}
