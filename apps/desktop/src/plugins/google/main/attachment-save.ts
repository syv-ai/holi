import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { numberedPath, vaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { join } from 'node:path'
import { withFileLock } from '../../../main/plugin-api'

const ATTACHMENTS_DIR = 'attachments'

const MAX_STEM = 100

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

function cleanName(filename: string): string {
  const cleaned = (filename.split(/[/\\]/).pop() ?? '')
    .normalize('NFC')
    .replace(/[\p{Cc}<>:"|?*]/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.local(?=\.)/g, '')
    .replace(/^[\s.]+|(?<![\s.])[\s.]+$/g, '')
  return cleaned === '' ? 'attachment' : cleaned
}

/** @public */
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

export async function saveAttachment(
  root: string,
  attachment: { filename: string; mimeType: string; bytes: Uint8Array },
  publish = (path: string, bytes: Uint8Array) => writeFile(path, bytes, { flag: 'wx' }),
): Promise<string> {
  await mkdir(join(root, ATTACHMENTS_DIR), { recursive: true })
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
        await publish(abs, attachment.bytes)
        return path
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  })
}
