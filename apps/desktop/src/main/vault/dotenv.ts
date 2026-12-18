import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const ENV_FILES = ['.env', '.env.local'] as const

/** @public */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (m === null) continue
    const [, key, rest] = m as unknown as [string, string, string]
    const quote = rest[0]
    if (quote === '"' || quote === "'") {
      const end = rest.indexOf(quote, 1)
      const inner = end === -1 ? rest.slice(1) : rest.slice(1, end)
      out[key] = quote === '"' ? inner.replace(/\\n/g, '\n') : inner
    } else {
      out[key] = rest.replace(/\s+#.*$/, '').trim()
    }
  }
  return out
}

export async function readVaultEnv(root: string): Promise<Record<string, string>> {
  const merged: Record<string, string> = {}
  for (const file of ENV_FILES) {
    const text = await readFile(join(root, file), 'utf8').catch(() => null)
    if (text !== null) Object.assign(merged, parseDotenv(text))
  }
  return merged
}
