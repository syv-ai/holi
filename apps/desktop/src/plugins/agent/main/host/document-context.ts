import { lstatSync } from 'node:fs'
import { isSecretPath, vaultRelPath, type VaultRelPath } from '@holi/shared'
import { exactPathSync } from '@holi/shared/path-safety-node'

/** Parse persisted document metadata without accepting aliases or unsafe paths. */
export function parseDocumentPath(raw: unknown): VaultRelPath | null {
  if (typeof raw !== 'string') return null
  try {
    const path = vaultRelPath(raw)
    if (
      path !== raw ||
      !path.endsWith('.md') ||
      isSecretPath(path) ||
      path
        .split('/')
        .some(
          (part) =>
            part.includes('.local.') ||
            ['.holi', '.claude', '.codex', '.pi', '.agents', '.git'].includes(part),
        )
    )
      return null
    return path
  } catch {
    return null
  }
}

/** Guidance for the opened document, only if it still names a safe regular file. */
export function documentContextFor(
  root: string,
  raw: unknown,
): { documentPath: VaultRelPath; appendSystemPrompt: string } | null {
  const documentPath = parseDocumentPath(raw)
  if (documentPath === null) return null
  try {
    const canonical = exactPathSync(root, documentPath)
    if (canonical === null || !lstatSync(canonical).isFile()) return null
  } catch {
    return null
  }
  return {
    documentPath,
    appendSystemPrompt: `The user opened this session from the document ${JSON.stringify(documentPath)}. Read that document before responding, and keep the work focused on it.`,
  }
}
