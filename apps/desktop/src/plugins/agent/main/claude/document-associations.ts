import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { JOB_ID } from './listing'
import { parseDocumentPath } from '../host/document-context'

/** Durable, vault-config-scoped associations for Holi-created Claude jobs. */
export interface DocumentAssociations {
  get(id: string): string | undefined
  set(id: string, documentPath: string): Promise<void>
  delete(id: string): Promise<void>
}

// Different activations of the same vault must not lose each other's writes.
const writes = new Map<string, Promise<void>>()

async function readAssociations(file: string): Promise<Map<string, string>> {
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
    if (!JOB_ID.test(id) || parseDocumentPath(path) === null)
      throw new Error('Malformed Claude document association store.')
    map.set(id, path as string)
  }
  return map
}

export async function openDocumentAssociations(configDir: string): Promise<DocumentAssociations> {
  const file = join(configDir, 'holi-document-associations.json')
  let map = await readAssociations(file)
  function change(id: string, documentPath?: string): Promise<void> {
    if (
      !JOB_ID.test(id) ||
      (documentPath !== undefined && parseDocumentPath(documentPath) === null)
    )
      return Promise.reject(new Error('Invalid Claude document association.'))
    const operation = (writes.get(file) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const next = await readAssociations(file)
        if (documentPath === undefined) next.delete(id)
        else {
          if (next.has(id)) throw new Error('That Claude job already has a document association.')
          next.set(id, documentPath)
        }
        await mkdir(dirname(file), { recursive: true })
        const temporary = `${file}.${randomUUID()}.tmp`
        try {
          await writeFile(temporary, `${JSON.stringify(Object.fromEntries(next))}\n`, {
            flag: 'wx',
          })
          await rename(temporary, file)
          map = next
        } finally {
          await rm(temporary, { force: true })
        }
      })
    writes.set(file, operation)
    void operation
      .finally(() => {
        if (writes.get(file) === operation) writes.delete(file)
      })
      .catch(() => {})
    return operation
  }
  return {
    get: (id) => map.get(id),
    set: (id, path) => change(id, path),
    delete: (id) => change(id),
  }
}
