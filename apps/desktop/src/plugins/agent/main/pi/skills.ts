import { statSync } from 'node:fs'
import { join } from 'node:path'

export function vaultSkills(root: string): string | undefined {
  const dir = join(root, '.claude', 'skills')
  try {
    return statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true ? dir : undefined
  } catch {
    return undefined
  }
}
