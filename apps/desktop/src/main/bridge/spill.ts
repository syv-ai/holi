import { writeOut } from '../vault/out-files'

export const SPILL_BYTES = 16 * 1024

const MAX_KEYS = 12

const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`

const keyList = (value: object): string => {
  const keys = Object.keys(value)
  const shown = keys.slice(0, MAX_KEYS).join(', ')
  return keys.length > MAX_KEYS ? `${shown} and ${keys.length - MAX_KEYS} more` : shown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const NOT_JSON = Symbol('not JSON')

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return NOT_JSON
  }
}

function describe(text: string, value: unknown): string {
  if (value === NOT_JSON) return `${text.split('\n').length} lines of text`
  if (Array.isArray(value)) {
    const first = value[0]
    const each = isRecord(first) ? `, each with keys ${keyList(first)}` : ''
    return `a JSON array of ${value.length} items${each}`
  }
  if (isRecord(value)) {
    const counted = Object.entries(value)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => `${k} has ${(v as unknown[]).length}`)
    const counts = counted.length > 0 ? ` (${counted.join(', ')})` : ''
    return `a JSON object with keys ${keyList(value)}${counts}`
  }
  return 'a JSON value'
}

export interface Spill {
  path: string
  bytes: number
  shape: string
}

export async function spillOutput(root: string, label: string, text: string): Promise<Spill> {
  const value = parsed(text)
  const json = value !== NOT_JSON
  const command = label.replace(/^holi /, '').replace(/\s+/g, '-')
  return {
    path: await writeOut(root, text, { ext: json ? 'json' : 'txt', tag: command }),
    bytes: Buffer.byteLength(text),
    shape: describe(text, value),
  }
}

export function spillNotice(label: string, spill: Spill, json: boolean): string {
  if (json) return JSON.stringify({ spilled: spill.path, bytes: spill.bytes, shape: spill.shape })
  return [
    `${label}: ${kb(spill.bytes)}, too long to print, written to`,
    `  ${spill.path}`,
    `It is ${spill.shape}.`,
    'Read only the part you need from it (jq, grep, or Read with an offset and limit).',
  ].join('\n')
}
