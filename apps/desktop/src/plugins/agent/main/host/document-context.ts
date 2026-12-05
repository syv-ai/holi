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
): { documentPath: VaultRelPath; appendSystemPrompt: string; isCurrent: () => boolean } | null {
  const documentPath = parseDocumentPath(raw)
  if (documentPath === null) return null
  let identity: ReturnType<typeof lstatSync>
  try {
    const canonical = exactPathSync(root, documentPath)
    if (canonical === null) return null
    identity = lstatSync(canonical)
    if (!identity.isFile()) return null
  } catch {
    return null
  }
  return {
    documentPath,
    // Re-check the exact file, not just another regular file at the same path.
    isCurrent: () => {
      try {
        const canonical = exactPathSync(root, documentPath)
        if (canonical === null) return false
        const now = lstatSync(canonical)
        return (
          now.isFile() &&
          now.dev === identity.dev &&
          now.ino === identity.ino &&
          now.birthtimeMs === identity.birthtimeMs
        )
      } catch {
        return false
      }
    },
    appendSystemPrompt: `The user opened this session from the document ${JSON.stringify(documentPath)}. Read that document before responding, and keep the work focused on it.`,
  }
}
