import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { isLocalOnlyPath, isSecretPath } from '@holi/shared'
import { CapabilityError } from '../../../main/plugin-api'
import type { MailPart } from './mime'

const MAX_BYTES = 18 * 1024 * 1024
const TYPES: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
}

export async function readMailFiles(paths: readonly string[]): Promise<MailPart[]> {
  const parts: MailPart[] = []
  let total = 0
  for (const path of paths) {
    const canonical = await realpath(path).catch(() => null)
    if (
      canonical === null ||
      isLocalOnlyPath(path) ||
      isSecretPath(path) ||
      isLocalOnlyPath(canonical) ||
      isSecretPath(canonical)
    ) {
      throw new CapabilityError('FORBIDDEN', 'This file cannot be attached.')
    }
    const prior = await lstat(path).catch(() => null)
    if (!prior || !prior.isFile() || prior.isSymbolicLink())
      throw new CapabilityError('FORBIDDEN', 'The selected file is not a regular file.')
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
      () => null,
    )
    if (!handle) throw new CapabilityError('FORBIDDEN', 'The selected file changed.')
    try {
      const info = await handle.stat()
      const current = await lstat(path).catch(() => null)
      if (
        !info.isFile() ||
        info.dev !== prior.dev ||
        info.ino !== prior.ino ||
        !current ||
        current.isSymbolicLink() ||
        current.dev !== info.dev ||
        current.ino !== info.ino ||
        (await realpath(path).catch(() => null)) !== canonical
      )
        throw new CapabilityError('FORBIDDEN', 'The selected file changed.')
      total += info.size
      if (total > MAX_BYTES) throw new CapabilityError('BAD_REQUEST', 'Attachments exceed 18 MiB.')
      const buffer = Buffer.alloc(info.size)
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0)
      if (bytesRead !== info.size)
        throw new CapabilityError('FORBIDDEN', 'The selected file changed.')
      const filename = basename(canonical)
      if (/[\r\n\0]/.test(filename)) throw new CapabilityError('BAD_REQUEST', 'Invalid filename.')
      parts.push({
        filename,
        mimeType: TYPES[extname(filename).toLowerCase()] ?? 'application/octet-stream',
        data: buffer.toString('base64'),
      })
    } finally {
      await handle.close()
    }
  }
  return parts
}
