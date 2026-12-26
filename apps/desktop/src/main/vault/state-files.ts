import { constants } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { vaultRelPath, type VaultRelPath } from '@holi/shared'
import { absPathFor, linkOnTheWay, readForChange, removeDocFile, writeAtomic } from './vault-files'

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
  options: { mode?: number; assertCurrent?: () => void } = {},
): Promise<boolean> {
  return unlessLinked(root, file, (rel) =>
    writeAtomic(
      root,
      rel,
      data,
      async () => {
        await refuseLink(root, rel)
        options.assertCurrent?.()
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
