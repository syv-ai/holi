import {
  isAgentSurfacePath,
  isAppWritablePath,
  isDailyNoteFilename,
  isLocalOnlyPath,
  isVaultConfigPath,
  SCRATCHPAD_PATH,
  TASKS_CLAIM,
  type VaultSnapshot,
} from '@holi/shared'
import type { PathClaim } from '@/state/plugin-types'

export function mdxUpgradeMove(
  path: string,
  snapshot: VaultSnapshot,
  claims: readonly PathClaim[],
): { from: string; to: string } | null {
  if (!path.toLowerCase().endsWith('.md')) return null
  if (!isOrdinaryNotePath(path) || !isMovable(path, claims)) return null
  if (snapshot.claimed[TASKS_CLAIM]?.items.some((item) => item.path === path)) return null
  if (snapshot.claimed[TASKS_CLAIM]?.broken.some((item) => item.path === path)) return null
  const source = snapshot.docs.find((doc) => doc.path === path)
  if (!source || source.kind === 'daily') return null

  const to = `${path.slice(0, -3)}.mdx`
  if (isTaken(to, snapshot, claims)) return null
  return { from: path, to }
}

export function mdxDowngradeMove(
  path: string,
  snapshot: VaultSnapshot,
  claims: readonly PathClaim[],
): { from: string; to: string } | null {
  if (!path.toLowerCase().endsWith('.mdx')) return null
  const to = `${path.slice(0, -4)}.md`
  if (!isOrdinaryNotePath(to) || !isMovable(to, claims) || !isMovable(path, claims)) return null
  if (!snapshot.files.some((file) => file.path === path)) return null
  if (isTaken(to, snapshot, claims)) return null
  return { from: path, to }
}

export type MdxOnlySyntax = 'esm' | 'jsx' | 'expression'

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[\s\S]*?\1/g

export function mdxOnlySyntax(source: string): MdxOnlySyntax | null {
  const lines = source.split(/\r?\n/)
  let fence: string | null = null
  let start = 0
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end > 0) start = end + 1
  }
  for (const line of lines.slice(start)) {
    const marker = FENCE.exec(line)?.[1]
    if (fence !== null) {
      if (
        marker !== undefined &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        line.trim() === marker
      )
        fence = null
      continue
    }
    if (marker !== undefined) {
      fence = marker
      continue
    }
    if (/^(import|export)\s/.test(line)) return 'esm'
    const prose = line.replace(INLINE_CODE, '').replace(/\\[{}<]/g, '')
    if (/<\/?(?:[A-Z]|>|[a-z][\w$]*(?:\.[A-Za-z_$][\w$]*)+)/.test(prose)) return 'jsx'
    if (/[{}]/.test(prose)) return 'expression'
  }
  return null
}

function isOrdinaryNotePath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return (
    path !== SCRATCHPAD_PATH &&
    !isLocalOnlyPath(path) &&
    !/(?:^|\/)task\.[^/]+\.md$/i.test(path) &&
    !isDailyNoteFilename(name)
  )
}

function isMovable(path: string, claims: readonly PathClaim[]): boolean {
  return (
    isAppWritablePath(path) &&
    !isAgentSurfacePath(path) &&
    !isVaultConfigPath(path) &&
    !claims.some((claim) => ownsPath(claim, path))
  )
}

function isTaken(to: string, snapshot: VaultSnapshot, claims: readonly PathClaim[]): boolean {
  const destination = to.toLowerCase()
  return (
    snapshot.docs.some((entry) => entry.path.toLowerCase() === destination) ||
    snapshot.files.some((entry) => entry.path.toLowerCase() === destination) ||
    snapshot.dirs.some((dir) => dir.toLowerCase() === destination) ||
    claims.some((claim) => ownsPath(claim, to))
  )
}

function ownsPath(claim: PathClaim, path: string): boolean {
  return (
    claim.match(path) &&
    (claim.view !== undefined ||
      claim.retainView === true ||
      claim.folder !== undefined ||
      claim.decorate !== undefined ||
      claim.hover !== undefined ||
      claim.banner !== undefined ||
      claim.normalize !== undefined ||
      claim.create !== undefined)
  )
}
