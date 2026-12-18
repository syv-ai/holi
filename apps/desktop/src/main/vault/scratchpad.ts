import { SCRATCHPAD_PATH } from '@holi/shared'

export function isScratchpadPath(path: string): boolean {
  return path === SCRATCHPAD_PATH
}

export function scratchpadContentPaths(
  renamed: readonly { from: string; to: string }[],
): ReadonlySet<string> {
  return new Set([
    SCRATCHPAD_PATH,
    ...renamed.filter(({ from }) => isScratchpadPath(from)).map(({ to }) => to),
  ])
}
