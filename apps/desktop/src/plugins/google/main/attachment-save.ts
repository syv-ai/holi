/**
 * A mail attachment saved into the vault (docs/features/google.md, Mail).
 *
 * It lands as a local file, `attachments/<name>.local.<ext>`: on this machine
 * only, until the person chooses Keep in vault, which takes the marker out
 * (`keptInVaultPath`, `packages/shared`). A file someone else sent is not
 * published to every collaborator by opening it.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { readdir, writeFile } from 'node:fs/promises'
import { numberedPath, vaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { withFileLock } from '../../../main/plugin-api'

const ATTACHMENTS_DIR = 'attachments'

/** The longest name kept, in characters, before the marker and extension. */
const MAX_STEM = 100

/** An extension for a file whose name has none, by its declared type. */
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/csv': 'csv',
  'text/calendar': 'ics',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/zip': 'zip',
}

/**
 * A sender's file name as a vault name: its last segment, without control
 * characters, characters another OS's file system refuses, leading dots (a
 * hidden file the tree would not show) or a `.local.` marker of its own.
 */
function cleanName(filename: string): string {
  const cleaned = (filename.split(/[/\\]/).pop() ?? '')
    .normalize('NFC')
    .replace(/[\p{Cc}<>:"|?*]/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.local(?=\.)/g, '')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  return cleaned === '' ? 'attachment' : cleaned
}

/**
 * Where an attachment named `filename` is saved: `attachments/<name>.local.<ext>`,
 * the marker before the extension so the file keeps its type. A name without
 * an extension takes one from `mimeType`, else `bin`, since the marker needs
 * something after it. A name `taken` says is used gets a number, as a new
 * note's does: `report 2.local.pdf`.
 * @public exported for its test
 */
export function attachmentPath(
  filename: string,
  mimeType: string,
  taken: (path: string) => boolean,
): string {
  const name = cleanName(filename)
  const dot = name.lastIndexOf('.')
  const [stem, ext] =
    dot > 0
      ? [name.slice(0, dot), name.slice(dot + 1)]
      : [name, EXTENSIONS[mimeType.toLowerCase()] ?? 'bin']
  const short = [...stem].slice(0, MAX_STEM).join('').trimEnd()
  const first = `${ATTACHMENTS_DIR}/${short}.local.${ext}`
  let n = 1
  while (taken(numberedPath(first, n))) n++
  return numberedPath(first, n)
}

/**
 * Write `bytes` to a free `attachmentPath` in the vault at `root`, and say
 * where. The folder is held while the name is chosen and written, so two
 * saves of one name never land on one file. A name is taken whatever its
 * case: macOS would open the one already there.
 */
export async function saveAttachment(
  root: string,
  attachment: { filename: string; mimeType: string; bytes: Uint8Array },
  publish = (path: string, bytes: Uint8Array) => writeFile(path, bytes, { flag: 'wx' }),
): Promise<string> {
  const folder = await exactPath(root, vaultRelPath(ATTACHMENTS_DIR))
  if (folder === null)
    throw new Error(`refused to write into ${ATTACHMENTS_DIR}: not a plain folder`)
  return withFileLock(folder, async () => {
    while (true) {
      const names = new Set(
        (await readdir(folder).catch(() => [])).map((name) => name.toLowerCase()),
      )
      const path = attachmentPath(attachment.filename, attachment.mimeType, (candidate) =>
        names.has(candidate.slice(ATTACHMENTS_DIR.length + 1).toLowerCase()),
      )
      const rel = vaultRelPath(path)
      const abs = await exactPath(root, rel)
      if (abs === null) throw new Error(`refused to write ${path}`)
      try {
        // Exclusive creation closes the gap between enumeration and publication:
        // an unrelated writer may have occupied this name in the meantime.
        await publish(abs, attachment.bytes)
        return path
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  })
}
