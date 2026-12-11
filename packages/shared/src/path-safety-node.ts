import { lstat, realpath } from 'node:fs/promises'
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { PathSafetyError, vaultRelPath } from './path-safety'

export async function resolveRelative(vaultRoot: string, rel: string): Promise<string> {
  const validated = vaultRelPath(rel)
  const root = await realpath(vaultRoot)
  const abs = join(root, validated)

  let anchor = abs
  const suffix: string[] = []
  let canonicalAnchor: string
  for (;;) {
    try {
      canonicalAnchor = await realpath(anchor)
      break
    } catch {
      const parent = dirname(anchor)
      if (parent === anchor) {
        throw new PathSafetyError(`path has no existing ancestor: ${rel}`)
      }
      suffix.push(basename(anchor))
      anchor = parent
    }
  }

  if (canonicalAnchor !== root && !canonicalAnchor.startsWith(root + sep)) {
    throw new PathSafetyError(`path escapes vault: ${rel}`)
  }
  return join(canonicalAnchor, ...suffix.reverse())
}

export async function exactPath(root: string, rel: string): Promise<string | null> {
  let validated
  try {
    validated = vaultRelPath(rel)
  } catch {
    return null
  }
  const canonicalRoot = await realpath(root).catch(() => null)
  if (canonicalRoot === null) return null
  const abs = join(canonicalRoot, validated)
  for (let anchor = abs; ;) {
    const canonical = await realpath(anchor).catch(() => null)
    if (canonical !== null) return canonical === anchor ? abs : null
    if (
      await lstat(anchor).then(
        () => true,
        () => false,
      )
    )
      return null
    const parent = dirname(anchor)
    if (parent === anchor) return null
    anchor = parent
  }
}

export function exactPathSync(root: string, rel: string): string | null {
  let validated
  try {
    validated = vaultRelPath(rel)
  } catch {
    return null
  }
  let canonicalRoot: string
  try {
    canonicalRoot = realpathSync(root)
  } catch {
    return null
  }
  const abs = join(canonicalRoot, validated)
  for (let anchor = abs; ;) {
    try {
      const canonical = realpathSync(anchor)
      return canonical === anchor ? abs : null
    } catch {
      try {
        lstatSync(anchor)
        return null
      } catch {
        const parent = dirname(anchor)
        if (parent === anchor) return null
        anchor = parent
      }
    }
  }
}
