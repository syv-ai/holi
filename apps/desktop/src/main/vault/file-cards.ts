import { readFile, stat } from 'node:fs/promises'
import { summarizeNote, type NoteSummary, type VaultRelPath } from '@holi/shared'
import type { CommitFact } from './file-facts'
import { absPathFor } from './vault-files'

export interface FileCard {
  path: string
  size: number
  last: CommitFact | null
  note?: NoteSummary
}

const FILE_CARDS_LIMIT = 200
const PARALLEL = 6

export async function fileCards(
  root: string,
  paths: readonly VaultRelPath[],
  lastCommit: (path: VaultRelPath) => Promise<CommitFact | null>,
): Promise<FileCard[]> {
  const wanted = paths.slice(0, FILE_CARDS_LIMIT)
  const out: FileCard[] = new Array(wanted.length)
  let next = 0
  const worker = async () => {
    while (next < wanted.length) {
      const i = next++
      const path = wanted[i]!
      out[i] = await cardFor(root, path, lastCommit)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, wanted.length) }, worker))
  return out
}

async function cardFor(
  root: string,
  path: VaultRelPath,
  lastCommit: (path: VaultRelPath) => Promise<CommitFact | null>,
): Promise<FileCard> {
  const abs = absPathFor(root, path)
  const [info, last] = await Promise.all([
    stat(abs).catch(() => null),
    lastCommit(path).catch(() => null),
  ])
  const card: FileCard = { path, size: info?.size ?? 0, last }
  if (/\.md$/i.test(path) && info !== null) {
    const text = await readFile(abs, 'utf8').catch(() => null)
    if (text !== null) card.note = summarizeNote(text)
  }
  return card
}
