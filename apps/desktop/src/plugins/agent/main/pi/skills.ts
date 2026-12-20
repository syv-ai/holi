import { statSync } from 'node:fs'
import { join } from 'node:path'

const SKILLS = '.claude/skills'

export function vaultSkills(root: string): string | undefined {
  try {
    return statSync(join(root, SKILLS), { throwIfNoEntry: false })?.isDirectory() === true
      ? SKILLS
      : undefined
  } catch {
    return undefined
  }
}
