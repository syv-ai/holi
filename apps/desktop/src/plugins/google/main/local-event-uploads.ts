import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, readdir, rename, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { mimeFor } from '../../../main/plugin-api'
import type { GoogleApi } from './api'
import { attachEventFiles } from './event-attachments'
import type { PermissionReceipts } from './permission-receipts'
import type { EventAttachmentTarget } from '../shared/event-attachments'

const LIMIT = 5_000_000
const DRIVE = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'

type Journal = {
  version: 1
  operationId: string
  createdAt: number
  bindingRevision: string
  target: EventAttachmentTarget
  name: string
  size: number
  mimeType: string
  checksum: string
  md5Checksum: string
  driveId?: string
  phase: 'staged' | 'dispatching' | 'uploaded' | 'attaching' | 'complete' | 'unknown'
  upload: 'not-started' | 'possible' | 'confirmed' | 'unknown'
  attachment?: Awaited<ReturnType<typeof attachEventFiles>>
}

type Staged = { journal: Journal; bytes: Buffer; close(): Promise<void> }

export type LocalEventUploadStatus = {
  operationId: string
  name: string
  size: number
  upload: Journal['upload']
  attachment: Journal['attachment'] | null
  driveUrl: string | null
  message: string | null
}

const targetKey = (target: EventAttachmentTarget) =>
  JSON.stringify([target.expectedAccountSub, target.calendarId, target.eventId])
const secretPath = (path: string) => {
  const parts = path.split(/[\\/]/)
  return parts.some(
    (part) =>
      part.includes('.local.') || /^\.env(?:\.|$)/i.test(part) || /^\.secrets(?:\.|$)/i.test(part),
  )
}

/** Owns one explicitly staged file at a time per event. Upload dispatch is journaled first
 * and is never replayed; status only reads Drive and Calendar. */
export function createLocalEventUploads(userData: string, receipts: PermissionReceipts) {
  const journals = new Map<string, Journal>()
  const staged = new Map<string, Staged>()
  const busy = new Set<string>()
  const controllers = new Map<string, AbortController>()
  const journalPath = (id: string) => join(userData, `google-local-event-upload-${id}.json`)

  async function persist(journal: Journal) {
    const path = journalPath(journal.operationId)
    const temp = `${path}.${randomUUID()}.tmp`
    const file = await open(temp, 'wx', 0o600)
    try {
      await file.writeFile(JSON.stringify(journal))
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await rename(temp, path)
      if (process.platform !== 'win32') {
        const dir = await open(userData, 'r')
        try {
          await dir.sync()
        } finally {
          await dir.close()
        }
      }
    } finally {
      await unlink(temp).catch(() => {})
    }
    journals.set(journal.operationId, journal)
  }

  async function load(operationId: string): Promise<Journal | null> {
    const inMemory = journals.get(operationId)
    if (inMemory) return inMemory
    if (!/^[0-9a-f-]{36}$/i.test(operationId)) throw new Error('Invalid local upload operation.')
    let raw: string
    try {
      raw = await readFile(journalPath(operationId), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    const journal = JSON.parse(raw) as Journal
    if (
      journal.version !== 1 ||
      journal.operationId !== operationId ||
      !Number.isSafeInteger(journal.createdAt) ||
      typeof journal.bindingRevision !== 'string' ||
      !journal.target ||
      typeof journal.target.expectedAccountSub !== 'string' ||
      typeof journal.target.calendarId !== 'string' ||
      typeof journal.target.eventId !== 'string' ||
      typeof journal.name !== 'string' ||
      !Number.isSafeInteger(journal.size) ||
      journal.size < 0 ||
      !/^[a-f0-9]{64}$/.test(journal.checksum) ||
      !/^[a-f0-9]{32}$/.test(journal.md5Checksum) ||
      (journal.driveId !== undefined && typeof journal.driveId !== 'string') ||
      (journal.upload === 'possible' && !journal.driveId) ||
      !['staged', 'dispatching', 'uploaded', 'attaching', 'complete', 'unknown'].includes(
        journal.phase,
      ) ||
      !['not-started', 'possible', 'confirmed', 'unknown'].includes(journal.upload)
    )
      throw new Error('Local upload recovery record is invalid; refusing to continue.')
    journals.set(operationId, journal)
    return journal
  }

  async function choose(
    target: EventAttachmentTarget,
    selectedPath: string | null,
    bindingRevision: string,
  ): Promise<{ operationId: string; name: string; size: number; mimeType: string } | null> {
    if (selectedPath === null) return null
    const key = targetKey(target)
    if (busy.has(key))
      throw new Error('A local file operation is already in progress for this event.')
    const existing = await readdir(userData)
    for (const name of existing.filter(
      (entry) => entry.startsWith('google-local-event-upload-') && entry.endsWith('.json'),
    )) {
      const prior = await load(name.slice('google-local-event-upload-'.length, -'.json'.length))
      if (
        prior &&
        targetKey(prior.target) === key &&
        ['possible', 'unknown'].includes(prior.upload)
      ) {
        throw new Error('Resolve the earlier uncertain upload before choosing another file.')
      }
    }
    if (secretPath(selectedPath))
      throw new Error('Secret and machine-local files cannot be uploaded.')
    const handle = await open(selectedPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const before = await handle.stat()
      if (!before.isFile()) throw new Error('Choose a regular file.')
      if (before.size > LIMIT) throw new Error('Choose a file no larger than 5,000,000 bytes.')
      const bytes = await handle.readFile()
      const after = await handle.stat()
      if (
        bytes.length !== before.size ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw new Error('The selected file changed while it was being staged.')
      const operationId = randomUUID()
      const name = basename(selectedPath)
      const journal: Journal = {
        version: 1,
        operationId,
        createdAt: Date.now(),
        bindingRevision,
        target,
        name,
        size: bytes.length,
        mimeType: mimeFor(selectedPath) || 'application/octet-stream',
        checksum: createHash('sha256').update(bytes).digest('hex'),
        md5Checksum: createHash('md5').update(bytes).digest('hex'),
        phase: 'staged',
        upload: 'not-started',
      }
      await persist(journal)
      staged.set(operationId, { journal, bytes, close: () => handle.close() })
      return { operationId, name, size: bytes.length, mimeType: journal.mimeType }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async function submit(
    operationId: string,
    target: EventAttachmentTarget,
    api: GoogleApi,
    validate: () => Promise<void>,
    validateDrive: () => Promise<void>,
    bindingRevision: string,
    requestSignal?: AbortSignal,
  ): Promise<LocalEventUploadStatus> {
    const key = targetKey(target)
    if (busy.has(key))
      throw new Error('A local file operation is already in progress for this event.')
    busy.add(key)
    const controller = new AbortController()
    controllers.set(operationId, controller)
    const signal = requestSignal
      ? AbortSignal.any([requestSignal, controller.signal])
      : controller.signal
    try {
      let journal = await load(operationId)
      if (
        !journal ||
        targetKey(journal.target) !== key ||
        journal.bindingRevision !== bindingRevision
      )
        throw new Error(
          'This selection belongs to an earlier Google connection. Choose the file again.',
        )
      if (journal.upload !== 'not-started') return status(journal)
      const payload = staged.get(operationId)
      if (!payload) throw new Error('This selection is no longer available. Choose the file again.')
      await validateDrive()
      const generated = await api.get<{ ids?: string[] }>(
        `${DRIVE}/generateIds`,
        { count: '1' },
        validateDrive,
        { signal },
      )
      const driveId = generated.ids?.[0]
      if (!driveId) throw new Error('Google did not provide a Drive file ID; nothing was uploaded.')
      journal = { ...journal, driveId, phase: 'dispatching', upload: 'possible' }
      await persist(journal)
      const boundary = `holi-${randomUUID()}`
      const metadata = JSON.stringify({
        id: driveId,
        name: journal.name,
        mimeType: journal.mimeType,
      })
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${journal.mimeType}\r\n\r\n`,
        ),
        payload.bytes,
        Buffer.from(`\r\n--${boundary}--`),
      ])
      await validateDrive()
      const answer = await api.postBinary<{ id?: string }>(
        `${UPLOAD}?uploadType=multipart&ignoreDefaultVisibility=true&supportsAllDrives=false`,
        body,
        `multipart/related; boundary=${boundary}`,
        validateDrive,
        { signal },
      )
      await payload.close()
      staged.delete(operationId)
      if (!answer || answer.id !== driveId) {
        journal = { ...journal, phase: 'unknown', upload: 'unknown' }
        await persist(journal)
        return status(journal)
      }
      journal = { ...journal, phase: 'uploaded', upload: 'confirmed' }
      await persist(journal)
      await validate()
      journal = { ...journal, phase: 'attaching' }
      await persist(journal)
      const attachment = await attachEventFiles(api, target, [driveId], validate, {
        signal,
        receipts,
        validateDrive,
      })
      journal = { ...journal, phase: 'complete', attachment }
      await persist(journal)
      return status(journal)
    } catch (error) {
      const journal = await load(operationId).catch(() => null)
      if (journal?.upload === 'possible') {
        const uncertain = { ...journal, phase: 'unknown' as const, upload: 'unknown' as const }
        await persist(uncertain)
        const payload = staged.get(operationId)
        await payload?.close()
        staged.delete(operationId)
        return status(uncertain)
      }
      throw error
    } finally {
      busy.delete(key)
      controllers.delete(operationId)
    }
  }

  async function statusFor(
    target: EventAttachmentTarget,
    api: GoogleApi,
    validate: () => Promise<void>,
  ): Promise<LocalEventUploadStatus | null> {
    const files = await readdir(userData)
    const candidates = await Promise.all(
      files
        .filter((name) => name.startsWith('google-local-event-upload-') && name.endsWith('.json'))
        .map((name) => load(name.slice('google-local-event-upload-'.length, -'.json'.length))),
    )
    const journal = candidates
      .filter(
        (entry): entry is Journal =>
          entry !== null && targetKey(entry.target) === targetKey(target),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!journal) return null
    let current = journal
    if (current.upload === 'possible') {
      current = { ...current, phase: 'unknown', upload: 'unknown' }
      await persist(current)
    }
    if (current.upload === 'unknown' && current.driveId) {
      try {
        const found = await api.get<{ id: string; size?: string; md5Checksum?: string }>(
          `${DRIVE}/${encodeURIComponent(current.driveId)}`,
          { fields: 'id,size,md5Checksum' },
          validate,
        )
        if (
          found.id === current.driveId &&
          found.size === String(current.size) &&
          found.md5Checksum === current.md5Checksum
        ) {
          // Read-only observation can inform the person, but never changes authorization to attach.
          return status(
            current,
            `https://drive.google.com/open?id=${encodeURIComponent(current.driveId)}`,
          )
        }
      } catch {
        /* 404 and all other failures do not prove the upload did not happen. */
      }
    }
    return status(current)
  }

  async function cancel(operationId: string, target: EventAttachmentTarget) {
    controllers.get(operationId)?.abort(new Error('Local upload cancelled.'))
    const payload = staged.get(operationId)
    const journal = await load(operationId)
    if (
      journal &&
      targetKey(journal.target) === targetKey(target) &&
      journal.upload === 'not-started'
    ) {
      staged.delete(operationId)
      await payload?.close()
      await persist({ ...journal, phase: 'unknown', upload: 'not-started' })
    }
  }

  function status(
    journal: Journal,
    driveUrl: string | null = journal.driveId
      ? `https://drive.google.com/open?id=${encodeURIComponent(journal.driveId)}`
      : null,
  ): LocalEventUploadStatus {
    return {
      operationId: journal.operationId,
      name: journal.name,
      size: journal.size,
      upload: journal.upload,
      attachment: journal.attachment ?? null,
      driveUrl,
      message:
        journal.upload === 'unknown'
          ? 'Google may have received this file. Check Drive; this operation will not upload it again.'
          : journal.upload === 'confirmed' && journal.attachment?.attachmentStatus !== 'attached'
            ? 'The file is in Drive, but Calendar attachment was not confirmed. Add the existing file from Drive.'
            : journal.upload === 'confirmed' && journal.attachment?.attachmentStatus === 'attached'
              ? journal.attachment.sharingComplete
                ? 'The file was uploaded and attached; guest access was confirmed under the existing private sharing rules.'
                : 'The file was uploaded and attached; some guest access remains unconfirmed.'
              : journal.upload === 'not-started'
                ? 'The staged selection was not uploaded. Choose the file again to start a new action.'
                : null,
    }
  }

  async function dispose() {
    for (const controller of controllers.values())
      controller.abort(new Error('Google plugin stopped.'))
    controllers.clear()
    await Promise.all([...staged.values()].map(({ close }) => close().catch(() => undefined)))
    staged.clear()
  }

  return { choose, submit, status: statusFor, cancel, dispose }
}
