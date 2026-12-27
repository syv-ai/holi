import { LOCAL_ONLY_IGNORE_LINES, OS_JUNK_FILES } from '@holi/shared'
import { TMP_IGNORE_LINE } from '../vault-files'

const LOCAL_ONLY_HEADER = '# Machine-local, never committed. Managed by Holi.'
const OS_JUNK_HEADER = '# OS junk, never committed. Managed by Holi.'

export function gitignoreWith(
  existing: string | null,
  lines: readonly string[],
  header: string = LOCAL_ONLY_HEADER,
): string | null {
  const present = new Set((existing ?? '').split('\n').map((line) => line.trim()))
  const missing = [...new Set(lines)].filter((line) => !present.has(line))
  if (missing.length === 0) return null

  if (existing === null || existing.trim() === '') {
    return `${header}\n${missing.join('\n')}\n`
  }
  const base = existing.endsWith('\n') ? existing : `${existing}\n`
  return `${base}\n${header}\n${missing.join('\n')}\n`
}

export function vaultGitignore(
  existing: string | null,
  fragments: readonly string[] = [],
): string | null {
  const local = gitignoreWith(existing, [...LOCAL_ONLY_IGNORE_LINES, TMP_IGNORE_LINE, ...fragments])
  return gitignoreWith(local ?? existing, OS_JUNK_FILES, OS_JUNK_HEADER) ?? local
}
