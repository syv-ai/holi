import { constants } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { vaultRelPath, type VaultRelPath } from '@holi/shared'
import { JsonFileUpdateCancelledError } from '../json-file-store'
import {
  absPathFor,
  linkOnTheWay,
  readForChange,
  removeDocFile,
  withFileLock,
  writeAtomic,
} from './vault-files'

class StateLinkError extends Error {
  constructor(readonly link: string) {
    super(`${link} is a link`)
    this.name = 'StateLinkError'
  }
}

const logged = new Set<string>()

async function refuseLink(root: string, rel: VaultRelPath): Promise<void> {
  const link = await linkOnTheWay(root, rel)
  if (link !== null) throw new StateLinkError(link)
}

async function unlessLinked(
  root: string,
  file: string,
  work: (rel: VaultRelPath) => Promise<void>,
): Promise<boolean> {
  const rel = vaultRelPath(file)
  try {
    await refuseLink(root, rel)
    await work(rel)
    return true
  } catch (error) {
    if (!(error instanceof StateLinkError)) throw error
    const key = `${root}\0${error.link}`
    if (!logged.has(key)) {
      logged.add(key)
      console.error(`[vault] ${error.link} in ${root} is a link, so Holi keeps no state there`)
    }
    return false
  }
}

export async function readStateFile(root: string, file: string): Promise<string | null> {
  let text: string | null = null
  await unlessLinked(root, file, async (rel) => {
    text = await readForChange(root, rel).then(
      (bytes) => bytes.toString('utf8'),
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      },
    )
  })
  return text
}

export function writeStateFile(
  root: string,
  file: string,
  data: string,
  options: { mode?: number; assertCurrent?: () => void | Promise<void> } = {},
): Promise<boolean> {
  return unlessLinked(root, file, (rel) =>
    writeAtomic(
      root,
      rel,
      data,
      async () => {
        await refuseLink(root, rel)
        await options.assertCurrent?.()
      },
      undefined,
      options.mode,
    ),
  )
}

const APPEND_UNLINKED =
  constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0)

export function appendStateFile(root: string, file: string, text: string): Promise<boolean> {
  return unlessLinked(root, file, async (rel) => {
    const abs = absPathFor(root, rel)
    await mkdir(dirname(abs), { recursive: true })
    await refuseLink(root, rel)
    await appendFile(abs, text, { flag: APPEND_UNLINKED })
  })
}

export function removeStateFile(root: string, file: string): Promise<boolean> {
  return unlessLinked(root, file, (rel) => removeDocFile(root, rel))
}

export function changeStateFolder(
  root: string,
  folder: string,
  work: (refuseLinks: () => Promise<void>) => Promise<void>,
): Promise<boolean> {
  return unlessLinked(root, folder, (rel) => work(() => refuseLink(root, rel)))
}

export interface StateFileStore<T> {
  read(): Promise<T>
  update(
    change: (current: T) => T | Promise<T>,
    stillOwned?: () => boolean | Promise<boolean>,
  ): Promise<T>
}

export function stateFileStore<T>(
  root: string,
  file: string,
  parse: (raw: unknown) => T,
): StateFileStore<T> {
  const read = async (): Promise<T> => {
    const text = await readStateFile(root, file)
    let raw: unknown = null
    try {
      if (text !== null) raw = JSON.parse(text)
    } catch {
      raw = null
    }
    return parse(raw)
  }
  return {
    read,
    update: (change, stillOwned) =>
      withFileLock(absPathFor(root, vaultRelPath(file)), async () => {
        const next = await change(await read())
        await writeStateFile(root, file, `${JSON.stringify(next, null, 2)}\n`, {
          assertCurrent: async () => {
            if (stillOwned !== undefined && !(await stillOwned()))
              throw new JsonFileUpdateCancelledError()
          },
        })
        return next
      }),
  }
}
