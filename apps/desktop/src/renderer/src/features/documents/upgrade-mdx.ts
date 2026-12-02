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

/** Return the exact source pair when an ordinary note can safely become MDX. */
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

/**
 * The way back: an MDX file becomes the ordinary note it would have been,
 * under the same rules the upgrade applies to that note. Whether its text
 * still fits in Markdown is `mdxOnlySyntax`'s question, asked separately so
 * the action can say why it is off.
 */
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

/** What MDX reads differently from Markdown, named for the reason a downgrade is off. */
export type MdxOnlySyntax = 'esm' | 'jsx' | 'expression'

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INLINE_CODE = /(`+)[\s\S]*?\1/g

/**
 * The first construct in an MDX source that Markdown would read as plain
 * text, or null when the file means the same as Markdown: top-level
 * `import`/`export`, a component or fragment tag (lower-case tags are HTML,
 * which Markdown keeps), and a `{…}` expression. Frontmatter, fenced code,
 * inline code and escaped characters are skipped, as MDX skips them. A
 * line-level read, not a parse: it errs towards keeping a file MDX.
 */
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
    // An escaped `\{` or `\<` is text in both.
    const prose = line.replace(INLINE_CODE, '').replace(/\\[{}<]/g, '')
    if (/<\/?(?:[A-Z]|>|[a-z][\w$]*(?:\.[A-Za-z_$][\w$]*)+)/.test(prose)) return 'jsx'
    if (/[{}]/.test(prose)) return 'expression'
  }
  return null
}

/** Not a note Holi gives a meaning of its own: the scratchpad, a task, a
 *  daily note, or a machine-local file. */
function isOrdinaryNotePath(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return (
    path !== SCRATCHPAD_PATH &&
    !isLocalOnlyPath(path) &&
    !/(?:^|\/)task\.[^/]+\.md$/i.test(path) &&
    !isDailyNoteFilename(name)
  )
}

/** A path the user's content lives at, which no plugin owns. */
function isMovable(path: string, claims: readonly PathClaim[]): boolean {
  return (
    isAppWritablePath(path) &&
    !isAgentSurfacePath(path) &&
    !isVaultConfigPath(path) &&
    !claims.some((claim) => ownsPath(claim, path))
  )
}

/** Something already sits at the destination, whatever its case, or a plugin owns it. */
function isTaken(to: string, snapshot: VaultSnapshot, claims: readonly PathClaim[]): boolean {
  const destination = to.toLowerCase()
  return (
    snapshot.docs.some((entry) => entry.path.toLowerCase() === destination) ||
    snapshot.files.some((entry) => entry.path.toLowerCase() === destination) ||
    snapshot.dirs.some((dir) => dir.toLowerCase() === destination) ||
    claims.some((claim) => ownsPath(claim, to))
  )
}

/** Row-menu items add actions to a path; they do not make it plugin-owned. */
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
