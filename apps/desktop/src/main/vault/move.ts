import { readFile, realpath } from 'node:fs/promises'
import { rewriteWikiLinksMulti, vaultRelPath } from '@holi/shared'
import { moveNoteComments } from './note-comments'
import { isScratchpadPath } from './scratchpad'
import { refuseUnconfirmedShare, type PathMove } from './share-guard'
import {
  absPathFor,
  carryFolder,
  listFiles,
  lockPath,
  refuseLinked,
  removeDocFile,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from './vault-files'

type Moved = { rewritten: { path: string; count: number }[]; comments: string[] }

let moving: Promise<unknown> = Promise.resolve()

export function oneMoveAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = moving.then(work)
  moving = run.catch(() => {})
  return run
}

export async function relinkNote(
  root: string,
  path: string,
  rewrite: (text: string) => { text: string; count: number },
): Promise<number> {
  const rel = vaultRelPath(path)
  return withFileLock(await lockPath(root, rel), async () => {
    const text = await readFile(absPathFor(root, rel), 'utf8').catch(() => null)
    if (text === null) return 0
    const { text: next, count } = rewrite(text)
    if (count > 0) await writeAtomic(root, rel, next)
    return count
  })
}

export function moveNotes(
  root: string,
  moves: PathMove[],
  { share, folders = [] }: { share: boolean; folders?: PathMove[] },
): Promise<Moved> {
  return oneMoveAtATime(async () => {
    await refuseUnconfirmedShare(root, share, moves, folders)
    for (const folder of folders) {
      await refuseLinked(root, vaultRelPath(folder.from))
      await refuseLinked(root, vaultRelPath(folder.to))
    }
    const moved = await moveNow(root, moves)
    for (const folder of folders) {
      await carryFolder(root, vaultRelPath(folder.from), vaultRelPath(folder.to))
    }
    return moved
  })
}

async function moveNow(root: string, moves: { from: string; to: string }[]): Promise<Moved> {
  const map = new Map(moves.map((m) => [m.from, m.to]))
  const held = new Set<string>()
  for (const m of moves) held.add(m.from).add(m.to)
  const { rewritten, linksOnly } = await withFileLocks(
    root,
    [...held].map((p) => vaultRelPath(p)),
    () => moveLocked(root, map),
  )
  for (const path of linksOnly) {
    const count = await relinkNote(root, path, (text) => rewriteWikiLinksMulti(text, map))
    if (count > 0) rewritten.push({ path, count })
  }
  const comments = await moveNoteComments(root, moves)
  return { rewritten: rewritten.sort((a, b) => a.path.localeCompare(b.path)), comments }
}

async function moveLocked(
  root: string,
  map: Map<string, string>,
): Promise<{ rewritten: { path: string; count: number }[]; linksOnly: string[] }> {
  for (const [from, to] of map) {
    await refuseLinked(root, vaultRelPath(from))
    await refuseLinked(root, vaultRelPath(to))
  }

  const rewritten: { path: string; count: number }[] = []
  const linksOnly: string[] = []
  const planned = new Map<string, { dest: string; data: string | Uint8Array }>()

  for (const path of await listFiles(root)) {
    const dest = map.get(path)
    if (!path.endsWith('.md')) {
      if (dest !== undefined) {
        planned.set(path, { dest, data: await readFile(absPathFor(root, vaultRelPath(path))) })
      }
      continue
    }
    const protectedMove = isScratchpadPath(path) || (dest !== undefined && isScratchpadPath(dest))
    if (protectedMove) {
      if (dest !== undefined) {
        planned.set(path, { dest, data: await readFile(absPathFor(root, vaultRelPath(path))) })
      }
      continue
    }
    const text = await readFile(absPathFor(root, vaultRelPath(path)), 'utf8')
    const { text: next, count } = rewriteWikiLinksMulti(text, map)
    if (dest === undefined) {
      if (count > 0) linksOnly.push(path)
      continue
    }
    if (count > 0) rewritten.push({ path: dest, count })
    planned.set(path, { dest, data: next })
  }

  const destinations = new Set<string>()
  for (const start of planned.keys()) {
    const chain = []
    let path = start
    while (planned.has(path)) {
      const entry = planned.get(path)!
      chain.push(entry)
      planned.delete(path)
      path = entry.dest
    }
    for (const p of chain.reverse()) {
      const dest = vaultRelPath(p.dest)
      await writeAtomic(root, dest, p.data, () => refuseLinked(root, dest))
      destinations.add(await realpath(absPathFor(root, dest)))
    }
  }
  for (const from of map.keys()) {
    const rel = vaultRelPath(from)
    await refuseLinked(root, rel)
    if (!destinations.has(await realpath(absPathFor(root, rel)))) await removeDocFile(root, rel)
  }
  return { rewritten, linksOnly }
}
