import { isAppPrivatePath } from './app-store'
import {
  AGENT_SURFACE_FILES,
  isAgentSurfacePath,
  isHiddenPath,
  isLocalOnlyPath,
  isMachineStatePath,
  isSecretPath,
  vaultRelPath,
} from './path-safety'

export const APP_SUFFIX = '.app'

export const LOCAL_APP_SUFFIX = '.local.app'

export function appSuffix(bundle: string): string {
  return bundle.endsWith(LOCAL_APP_SUFFIX) ? LOCAL_APP_SUFFIX : APP_SUFFIX
}

const isBundleName = (segment: string): boolean =>
  segment.endsWith(APP_SUFFIX) && segment.length > appSuffix(segment).length

export function isAppBundlePath(path: string): boolean {
  let normalized: string
  try {
    normalized = vaultRelPath(path)
  } catch {
    return false
  }
  if (normalized !== path) return false
  const segments = path.split('/')
  if (!isBundleName(segments[segments.length - 1]!)) return false
  if (segments.slice(0, -1).some(isBundleName)) return false
  return !isAgentSurfacePath(`${path}/`)
}

export function appBundleOf(filePath: string): string | null {
  const segments = filePath.split('/')
  for (let i = 1; i < segments.length; i++) {
    const prefix = segments.slice(0, i).join('/')
    if (isBundleName(segments[i - 1]!)) return isAppBundlePath(prefix) ? prefix : null
  }
  return null
}

const AGENT_INSTRUCTION_NAMES = new Set(['agents.md', 'claude.md'])
const AGENT_SURFACE_NAMES = new Set(AGENT_SURFACE_FILES.map((f) => f.toLowerCase()))

export function isAppWritablePath(path: string): boolean {
  return isSharedContentPath(path) && appBundleOf(path) === null
}

export function isSharedContentPath(path: string): boolean {
  return !(
    isHiddenPath(path) ||
    isLocalOnlyPath(path) ||
    isSecretPath(path) ||
    isMachineStatePath(path) ||
    isAgentSurfacePath(path) ||
    AGENT_SURFACE_NAMES.has(path.toLowerCase()) ||
    path.split('/').some((seg) => AGENT_INSTRUCTION_NAMES.has(seg.toLowerCase()))
  )
}

export function isAppFencedPath(path: string): boolean {
  if (isAgentSurfacePath(path) || isMachineStatePath(path) || isSecretPath(path)) return true
  const bundle = appBundleOf(path)
  return bundle !== null && isAppPrivatePath(path.slice(bundle.length + 1))
}
