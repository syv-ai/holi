import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { vaultRelPath } from './path-safety'

export const ICONS_FILE = '.holi/settings/icons.yaml'
export const ICONS_LOCAL_FILE = '.holi/settings/icons.local.yaml'

const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v')

const ONE_PICTOGRAPH = /^\p{Extended_Pictographic}\ufe0f?$/u

export function isOneEmoji(value: string): boolean {
  return (
    ONE_EMOJI.test(value) ||
    ONE_EMOJI.test(value.replace(/\ufe0f/g, '')) ||
    ONE_PICTOGRAPH.test(value)
  )
}

export interface ResolvedIconMap {
  icons: Record<string, string>
  warnings: string[]
}

function parseMap(json: string | null): Record<string, unknown> {
  if (json === null || json.trim() === '') return {}
  try {
    const parsed: unknown = parseYaml(json)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function resolveIconMap(
  committedJson: string | null,
  localJson: string | null,
): ResolvedIconMap {
  const warnings: string[] = []
  const icons: Record<string, string> = {}

  for (const raw of [parseMap(committedJson), parseMap(localJson)]) {
    for (const [key, value] of Object.entries(raw)) {
      let path: string
      try {
        path = vaultRelPath(key)
      } catch {
        warnings.push(`dropped unusable path "${key}"`)
        continue
      }
      if (typeof value !== 'string' || !isOneEmoji(value)) {
        warnings.push(`dropped "${key}": not a single emoji`)
        continue
      }
      icons[path] = value
    }
  }

  return { icons, warnings }
}

export function withIcon(json: string | null, path: string, emoji: string | null): string {
  const raw = parseMap(json)
  const rel = vaultRelPath(path)

  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    let normalized: string
    try {
      normalized = vaultRelPath(key)
    } catch {
      out[key] = value
      continue
    }
    if (normalized !== rel) out[normalized] = value
  }

  if (emoji !== null) {
    if (!isOneEmoji(emoji)) throw new Error(`not a single emoji: ${JSON.stringify(emoji)}`)
    out[rel] = emoji
  }

  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(out).sort()) sorted[key] = out[key]
  return stringifyYaml(sorted, { lineWidth: 0 })
}
