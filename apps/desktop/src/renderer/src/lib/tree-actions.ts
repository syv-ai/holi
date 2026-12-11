import { basename, expandToFiles, joinPath, parentOf, remapUnder } from './tree-paths'

export type Move = { from: string; to: string }
export function planMoveInto(docPaths: string[], sources: string[], destFolder: string): Move[] {
  return sources
    .flatMap((s) => remapUnder(docPaths, s, joinPath(destFolder, basename(s))))
    .filter((m) => m.from !== m.to)
}

export function planMoveFolders(
  dirs: Iterable<string>,
  sources: string[],
  destFolder: string,
): Move[] {
  const known = new Set(dirs)
  return sources
    .filter((source) => known.has(source))
    .map((from) => ({ from, to: joinPath(destFolder, basename(from)) }))
    .filter((m) => m.from !== m.to)
}

export function planRenameFolder(
  docPaths: string[],
  folder: string,
  newName: string,
): { dest: string; files: string[]; moves: Move[] } {
  const dest = joinPath(parentOf(folder), newName)
  const files = expandToFiles(docPaths, folder)
  const moves =
    dest === folder ? [] : remapUnder(docPaths, folder, dest).filter((m) => m.from !== m.to)
  return { dest, files, moves }
}
