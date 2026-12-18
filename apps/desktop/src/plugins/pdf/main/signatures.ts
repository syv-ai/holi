import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface SignatureStore {
  read(): Promise<string>
  write(json: string): Promise<void>
}

const isEntry = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'

export function createSignatureStore(path: string): SignatureStore {
  return {
    async read() {
      let raw: string
      try {
        raw = await readFile(path, 'utf8')
      } catch {
        return '[]'
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        return JSON.stringify(Array.isArray(parsed) ? parsed.filter(isEntry) : [])
      } catch {
        return '[]'
      }
    },

    async write(json) {
      const parsed: unknown = JSON.parse(json)
      if (!Array.isArray(parsed)) throw new Error('signatures must be a list')
      await mkdir(dirname(path), { recursive: true })
      const temporary = `${path}.tmp`
      await writeFile(temporary, `${JSON.stringify(parsed.filter(isEntry))}\n`, 'utf8')
      await rename(temporary, path)
    },
  }
}
