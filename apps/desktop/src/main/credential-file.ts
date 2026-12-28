import { lstatSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

function revision(path: string) {
  const file = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!file) return null
  if (!file.isFile()) throw new Error('Expected a credential file')
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
}

export async function guardCredentialFile(path: string, decode: (text: string) => unknown) {
  const original = revision(path)
  if (original !== null && !decode(await readFile(path, 'utf8')))
    throw new Error('Unreadable credential')
  return () => revision(path) === original
}
