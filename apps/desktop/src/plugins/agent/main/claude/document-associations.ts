import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { JOB_ID } from './listing'

/** Durable, vault-config-scoped associations for Holi-created Claude jobs. */
export interface DocumentAssociations {
  get(id: string): string | undefined
  set(id: string, documentPath: string): Promise<void>
}

export async function openDocumentAssociations(configDir: string): Promise<DocumentAssociations> {
  const file = join(configDir, 'holi-document-associations.json')
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    parsed = {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Malformed Claude document association store.')
  const map = new Map<string, string>()
  for (const [id, path] of Object.entries(parsed)) {
    if (
      !JOB_ID.test(id) ||
      typeof path !== 'string' ||
      path.length === 0 ||
      path.startsWith('/') ||
      path.split('/').includes('..')
    )
      throw new Error('Malformed Claude document association store.')
    map.set(id, path)
  }
  return {
    get: (id) => map.get(id),
    async set(id, documentPath) {
      if (!JOB_ID.test(id)) throw new Error('Invalid Claude job id.')
      map.set(id, documentPath)
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(temporary, `${JSON.stringify(Object.fromEntries(map))}\n`, { flag: 'wx' })
        await rename(temporary, file)
      } catch (error) {
        map.delete(id)
        throw error
      }
    },
  }
}
