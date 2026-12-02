/**
 * Path safety: the vault sandbox boundary (docs/architecture.md §Security
 * boundaries).
 *
 * This module is pure and browser-safe. The fs-canonicalizing half lives in
 * `path-safety-node.ts` (subpath export `@holi/shared/path-safety-node`).
 */

declare const brand: unique symbol

/** A validated, normalized vault-relative path (e.g. `projects/q2/roadmap.md`). */
export type VaultRelPath = string & { readonly [brand]: 'VaultRelPath' }

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PathSafetyError'
  }
}

/** Validate a raw string as a vault-relative path. Throws PathSafetyError. */
export function vaultRelPath(raw: string): VaultRelPath {
  if (raw === '') {
    throw new PathSafetyError('relative path is empty')
  }
  if (raw.includes('\0')) {
    throw new PathSafetyError('relative path contains NUL')
  }
  if (raw.includes('\\')) {
    throw new PathSafetyError(`path contains backslash (use '/'): ${raw}`)
  }
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new PathSafetyError(`expected relative path, got absolute: ${raw}`)
  }
  const segments = raw.split('/').filter((seg) => seg !== '' && seg !== '.')
  if (segments.includes('..')) {
    throw new PathSafetyError(`relative path contains '..': ${raw}`)
  }
  if (segments.length === 0) {
    throw new PathSafetyError(`relative path is empty after normalization: ${raw}`)
  }
  return segments.join('/') as VaultRelPath
}

/** Directories that are never vault content, matched on any path segment: the
 *  vault store never walks them, and a Holi link never names a file in one.
 *
 *  `.git` is the load-bearing one: left unignored it would fire the watcher on
 *  every commit Holi itself makes (an autosave loop), and a stray `.md` under
 *  `.git/` would surface as a note. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set(['.git', 'node_modules'])

/** Whether any folder on `path` is one of `IGNORED_DIRS`. */
export function isInIgnoredDir(path: string): boolean {
  return path.split('/').some((segment) => IGNORED_DIRS.has(segment))
}

/** A vault's identity, `owner/repo`: the form the GitHub API and `git clone`
 *  both speak, and what a Holi link names a vault by. */
const REMOTE_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

export function isRemote(value: string): boolean {
  // Guard the separator cases the regex would otherwise wave through: a leading,
  // trailing or doubled slash still has two non-empty-looking sides to a lazy
  // check, and the value ends up in a filesystem path.
  return REMOTE_RE.test(value) && !value.includes('..')
}

/** A secret file's name, in any folder: `.env`, `.env.local`, `.env.<x>`,
 *  `.secrets`, `.secrets.<x>`. The names people already keep secrets under,
 *  and nothing a note could be called (`env.md`, `secrets.md`). */
const SECRET_NAME = /^\.(env|secrets)(\..+)?$/i

/** Is `path` a secret file, or inside a folder named like one? Local-only,
 *  and never readable through a capability (`fences.ts`). */
export function isSecretPath(path: string): boolean {
  return path.split('/').some((segment) => SECRET_NAME.test(segment))
}

/** Machine-local paths that sync and export layers must never treat as
 * committed vault content, identified by their path alone: the `.local.`
 * marker in the file's name or in any folder above it
 * (`.holi/settings/app.local.yaml`, `USER.local.md`, and everything in a
 * personal app, `Home.local.app/…`), or a secret file's name (`.env`,
 * `isSecretPath`).
 *
 * The path is the whole rule on purpose: a file's git-vs-local status
 * must be legible from its path, never a special-cased exception. A folder
 * counts because git already says so: `*.local.*` has no slash, so it matches
 * a directory and ignores everything under it. */
export function isLocalOnlyPath(path: string): boolean {
  return path.split('/').some((segment) => /\.local\./.test(segment)) || isSecretPath(path)
}

/**
 * What Keep in vault renames a local file to, so it syncs: its name without
 * the `.local.` marker (`attachments/report.local.pdf` is
 * `attachments/report.pdf`). Null when the marker in its name is not what
 * keeps it local: there is none, a folder above it carries one, or it is a
 * secret file, which stays local whatever it is called.
 */
export function keptInVaultPath(path: string): string | null {
  const slash = path.lastIndexOf('/')
  const folder = path.slice(0, Math.max(slash, 0))
  const name = path.slice(slash + 1)
  if (!/\.local\./.test(name) || isLocalOnlyPath(folder) || isSecretPath(path)) return null
  const kept = `${path.slice(0, slash + 1)}${name.replace(/\.local(?=\.)/g, '')}`
  return isLocalOnlyPath(kept) ? null : kept
}

/**
 * The `.gitignore` lines corresponding, exactly, to `isLocalOnlyPath`.
 *
 * **These two must not drift, which is why they live together.** The sync
 * engine commits with `git add -A`, so this list, written into every vault's
 * `.gitignore`, is the only thing standing between a machine-local file and a
 * commit published to every collaborator.
 */
export const LOCAL_ONLY_IGNORE_LINES: readonly string[] = [
  '*.local.*',
  '.env',
  '.env.*',
  '.secrets',
  '.secrets.*',
]

/**
 * Files an operating system drops into folders on its own: Finder's
 * `.DS_Store`, Explorer's `Thumbs.db`. Never vault content, and never
 * committed.
 *
 * **A different kind of rule from `LOCAL_ONLY_IGNORE_LINES`**, so a separate
 * list: those are a person's files kept on one machine, these are nobody's.
 * Each is a bare file name, which as a `.gitignore` line matches it in every
 * folder, so this one list is both the vault store's filter and the lines the
 * seeded `.gitignore` carries.
 */
export const OS_JUNK_FILES: readonly string[] = ['.DS_Store', 'Thumbs.db']

/**
 * The sentinel that says a clone IS a Holi vault, and the durable on-disk twin
 * of the `holi-vault` GitHub topic.
 *
 * **Extensionless, and its EXISTENCE is the signal**: a flag, not a document
 * (like `py.typed` or `.gitkeep`). It still carries a single line, the format
 * version, so a future migration has something to branch on.
 *
 * At the top of `.holi/` rather than in `settings/` or `state/`: it is neither
 * a choice somebody made nor machine state.
 */
export const VAULT_MARKER_FILE = '.holi/vault'

/** The canonical per-vault local scratchpad, opened as an ordinary document. */
export const SCRATCHPAD_PATH = 'scratchpad.local.md'

/**
 * The shared, committed config files whose contents configure the whole vault:
 * `.holi/settings/app.yaml` (Holi) and `.claude/settings.json` (the agent). A
 * merge conflict in either can leave the vault misconfigured while it lasts, so
 * the sync UI surfaces it louder than a note conflict
 * (docs/features/vaults-sync.md). The `*.local.*` overrides are absent on
 * purpose: they never sync, so they cannot conflict.
 */
export const VAULT_CONFIG_FILES: readonly string[] = [
  '.holi/settings/app.yaml',
  '.claude/settings.json',
]

/** Whether a vault-relative path is one of `VAULT_CONFIG_FILES`: an exact
 * match, so `notes/settings.json` or `.holi/settings/app.local.yaml` is not one. */
export function isVaultConfigPath(path: string): boolean {
  return VAULT_CONFIG_FILES.includes(path)
}

/**
 * Whether a vault-relative path is "hidden" in the explorer: true iff any
 * `/`-segment starts with a dot (`.gitignore`, `.holi/…`, a nested `sub/.foo`).
 * Display-only, and unrelated to `isLocalOnlyPath`, which is about what git must
 * not commit.
 */
export function isHiddenPath(path: string): boolean {
  return path.split('/').some((seg) => seg.startsWith('.'))
}

/**
 * The marker file that keeps an otherwise-empty folder alive, since git tracks no
 * empty directory. It is a `dirs` signal, never a file leaf: being dot-prefixed it
 * is itself hidden, so the tree shows the *folder* from `dirs` rather than from
 * this file. */
export const GITKEEP = '.gitkeep'

/** Whether a path is a folder keep-marker (its basename is `.gitkeep`). */
export function isKeepFile(path: string): boolean {
  return (path.split('/').at(-1) ?? path) === GITKEEP
}

/**
 * The files that configure the assistant rather than hold content: the shared
 * instructions, the personal user model, and everything under `.claude/`.
 *
 * A vault app may neither read nor write them: that would be untrusted code
 * reading the user's memory, or rewriting `.claude/hooks/google-send-gate.mjs`,
 * the hook that asks before mail leaves.
 *
 * The rest of `.holi/` is deliberately absent: that is Holi's own config, not
 * the agent's. `.holi/memory/` and `.holi/schedules/` are the agent subtrees
 * under it (`MEMORY_DIR`, `SCHEDULES_SURFACE_DIR`).
 */
export const AGENT_SURFACE_FILES: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'MEMORY.md',
  'USER.local.md',
]

/** Where the vault's memory lives: under `.holi/` with Holi's other vault
 *  files, so the agent's notes to itself stay out of the user's notes. It is
 *  hidden in the tree like the rest of `.holi/`, and committed and synced like
 *  `.holi/settings/app.yaml`; only `.local.` files in it stay on one machine.
 *
 *  Declared here rather than in `memory-index.ts` because `isAgentSurfacePath`
 *  below needs it and that module imports this one. */
export const MEMORY_DIR = '.holi/memory'

/** Scheduled agents from before Holis, each read as a Holi in place
 *  (`schedule.ts`'s `SCHEDULES_DIR`, restated here for the same import-order
 *  reason as `MEMORY_DIR`). A prompt the agent runs unattended is the agent's
 *  surface: an app that could write one could make the agent do anything it
 *  may do without asking. */
export const SCHEDULES_SURFACE_DIR = '.holi/schedules'

/** Holi files (`holi.ts`'s `HOLIS_DIR`): instructions the agent runs
 *  unattended once approved, the agent's surface for the same reason. */
export const HOLIS_SURFACE_DIR = '.holi/holis'

/** Whether a vault-relative path is part of the agent surface. The four named
 *  files match **exactly** (like `isVaultConfigPath`, so `notes/AGENTS.md` is an
 *  ordinary note someone wrote); `.claude/`, `.holi/memory/`,
 *  `.holi/schedules/` and `.holi/holis/` match as whole subtrees.
 *
 *  **`.holi/memory/` is `MEMORY.md` subdivided**: what the user told the
 *  assistant does not become readable to untrusted app code by spreading it
 *  over more files. Root-anchored, so `notes/memory/x.md` stays an ordinary note.
 *
 *  **Git hooks are deliberately absent:** Holi's `pre-commit` lives in
 *  `.git/hooks/`, which the vault store never lists (`IGNORED_DIRS`), so it is
 *  unreachable through the app bridge by construction. A hook seeded into the
 *  tracked tree WOULD need to be here. */
export function isAgentSurfacePath(path: string): boolean {
  return (
    AGENT_SURFACE_FILES.includes(path) ||
    path.startsWith('.claude/') ||
    path.startsWith(`${MEMORY_DIR}/`) ||
    path.startsWith(`${SCHEDULES_SURFACE_DIR}/`) ||
    path.startsWith(`${HOLIS_SURFACE_DIR}/`)
  )
}

/** Where Holi keeps this machine's running state inside a vault: logs, the
 *  agent's per-turn files, and the loopback endpoints with their tokens. */
export const MACHINE_STATE_DIR = '.holi/state'

/** Whether a vault-relative path is machine state. A vault app may never read
 *  it, list it or learn its names: a bridge token there would let untrusted app
 *  code drive Holi as the agent does. Root-anchored, like the agent surface. */
export function isMachineStatePath(path: string): boolean {
  return path === MACHINE_STATE_DIR || path.startsWith(`${MACHINE_STATE_DIR}/`)
}

/**
 * `raw` as a vault path a person may be shown in a tab, or null: a real vault
 * path, not this machine's state (`.holi/state/` holds the bridge's tokens)
 * and not a secret file. Folded to lower case as well, since macOS opens
 * `.holi/State/x` as `.holi/state/x`. Main's `shownPath` refuses on it, and
 * the renderer checks it before opening what an app or a notice names.
 */
export function shownPathOrNull(raw: string): VaultRelPath | null {
  let rel: VaultRelPath
  try {
    rel = vaultRelPath(raw)
  } catch {
    return null
  }
  const folded = rel.toLowerCase()
  if (isMachineStatePath(rel) || isMachineStatePath(folded) || isSecretPath(rel)) return null
  return rel
}
