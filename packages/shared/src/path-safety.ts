declare const brand: unique symbol

export type VaultRelPath = string & { readonly [brand]: 'VaultRelPath' }

export class PathSafetyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PathSafetyError'
  }
}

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

export function isVaultPath(path: string): path is VaultRelPath {
  try {
    return vaultRelPath(path) === path
  } catch {
    return false
  }
}

export const IGNORED_DIRS: ReadonlySet<string> = new Set(['.git', 'node_modules'])

export function isInIgnoredDir(path: string): boolean {
  return path.split('/').some((segment) => IGNORED_DIRS.has(segment))
}

const REMOTE_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

export function isRemote(value: string): boolean {
  return REMOTE_RE.test(value) && !value.includes('..')
}

const SECRET_NAME = /^\.(env|secrets)(\..+)?$/i

export function isSecretPath(path: string): boolean {
  return path.split('/').some((segment) => SECRET_NAME.test(segment))
}

export function isLocalOnlyPath(path: string): boolean {
  return path.split('/').some((segment) => /\.local\./.test(segment)) || isSecretPath(path)
}

export function keptInVaultPath(path: string): string | null {
  const slash = path.lastIndexOf('/')
  const folder = path.slice(0, Math.max(slash, 0))
  const name = path.slice(slash + 1)
  if (!/\.local\./.test(name) || isLocalOnlyPath(folder) || isSecretPath(path)) return null
  const kept = `${path.slice(0, slash + 1)}${name.replace(/\.local(?=\.)/g, '')}`
  if (kept.lastIndexOf('.') <= slash + 1) return null
  return isLocalOnlyPath(kept) ? null : kept
}

export function keptLocalPath(path: string): string | null {
  if (isLocalOnlyPath(path)) return path
  const slash = path.lastIndexOf('/')
  const name = path.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return null
  return `${path.slice(0, slash + 1)}${name.slice(0, dot)}.local${name.slice(dot)}`
}

export function movesThatShare<T extends { from: string; to: string }>(moves: readonly T[]): T[] {
  return moves.filter((move) => isLocalOnlyPath(move.from) && !isLocalOnlyPath(move.to))
}

export const LOCAL_ONLY_IGNORE_LINES: readonly string[] = [
  '*.local.*',
  '.env',
  '.env.*',
  '.secrets',
  '.secrets.*',
]

export const OS_JUNK_FILES: readonly string[] = ['.DS_Store', 'Thumbs.db']

export const VAULT_MARKER_FILE = '.holi/vault'

export const SCRATCHPAD_PATH = 'scratchpad.local.md'

export const VAULT_CONFIG_FILES: readonly string[] = [
  '.holi/settings/app.yaml',
  '.claude/settings.json',
]

export function isVaultConfigPath(path: string): boolean {
  return VAULT_CONFIG_FILES.includes(path)
}

export function isHiddenPath(path: string): boolean {
  return path.split('/').some((seg) => seg.startsWith('.'))
}

export const GITKEEP = '.gitkeep'

export function isKeepFile(path: string): boolean {
  return (path.split('/').at(-1) ?? path) === GITKEEP
}

export const AGENT_SURFACE_FILES: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'MEMORY.md',
  'USER.local.md',
]

export const AGENT_INSTRUCTION_NAMES: readonly string[] = [
  'agents.md',
  'claude.md',
  'agents.override.md',
  'claude.local.md',
]

export const MEMORY_DIR = '.holi/memory'

export const SCHEDULES_SURFACE_DIR = '.holi/schedules'

export const HOLIS_SURFACE_DIR = '.holi/holis'

export function isAgentSurfacePath(path: string): boolean {
  return (
    AGENT_SURFACE_FILES.includes(path) ||
    path.startsWith('.claude/') ||
    path.startsWith(`${MEMORY_DIR}/`) ||
    path.startsWith(`${SCHEDULES_SURFACE_DIR}/`) ||
    path.startsWith(`${HOLIS_SURFACE_DIR}/`)
  )
}

export const MACHINE_STATE_DIR = '.holi/state'

export function isMachineStatePath(path: string): boolean {
  return path === MACHINE_STATE_DIR || path.startsWith(`${MACHINE_STATE_DIR}/`)
}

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
