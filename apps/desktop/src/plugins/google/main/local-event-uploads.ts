import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, readdir, realpath, rename, stat, unlink } from 'node:fs/promises'
import { isLocalOnlyPath, isSecretPath } from '@holi/shared'
import { basename, join } from 'node:path'
import { mimeFor } from '../../../main/plugin-api'
import { googleReconnectNeeded, isUncertainGoogleWrite, type GoogleApi } from './api'
import { attachEventFiles, checkEventFileAccess, eventAttachments } from './event-attachments'
import { isDriveFileId } from '../shared/drive-files'
import type { PermissionReceipts } from './permission-receipts'
import type { AttachEventFilesResult, EventAttachmentTarget } from '../shared/event-attachments'

const LIMIT = 5_000_000
const DRIVE = 'https://www.googleapis.com/drive/v3/files'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'

type Journal = {
  version: 1
  operationId: string
  createdAt: number
  bindingRevision: string
  remote: string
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
  cancelled?: boolean
}

type Staged = { journal: Journal; bytes: Buffer; close(): Promise<void> }

export type LocalEventUploadStatus = {
  operationId: string
  name: string
  size: number
  upload: Journal['upload']
  attachment: Journal['attachment'] | null
  driveUrl: string | null
  phase: Journal['phase']
  pending: boolean
  cancelled: boolean
  reconnect: boolean
  message: string | null
  accessCheck?: AttachEventFilesResult
}

const targetKey = (target: EventAttachmentTarget, remote: string) =>
  JSON.stringify([remote, target.expectedAccountSub, target.calendarId, target.eventId])
const secretPath = (path: string) => {
  const normalized = path.replaceAll('\\', '/')
  return isSecretPath(normalized) || isLocalOnlyPath(normalized)
}

/** Owns one explicitly staged file at a time per event. Upload dispatch is journaled first
 * and is never replayed; status only reads Drive and Calendar. */
export function createLocalEventUploads(
  userData: string,
  receipts: PermissionReceipts,
  persistenceFault?: (stage: 'before-write' | 'before-rename' | 'after-rename') => Promise<void>,
) {
  const journals = new Map<string, Journal>()
  const staged = new Map<string, Staged>()
  const busy = new Set<string>()
  const controllers = new Map<string, AbortController>()
  const cancelRequested = new Set<string>()
  const activation = new AbortController()
  let retired = false
  const picking = new Set<string>()
  const inFlight = new Set<Promise<unknown>>()
  const journalPath = (id: string) => join(userData, `google-local-event-upload-${id}.json`)
  const untilActive = <T>(work: Promise<T>) =>
    Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        if (activation.signal.aborted)
          reject(new Error('Google file uploads are no longer available.'))
        else
          activation.signal.addEventListener(
            'abort',
            () => reject(new Error('Google file uploads are no longer available.')),
            { once: true },
          )
      }),
    ])

  async function persist(journal: Journal) {
    const path = journalPath(journal.operationId)
    const temp = `${path}.${randomUUID()}.tmp`
    let file: Awaited<ReturnType<typeof open>> | undefined
    try {
      await persistenceFault?.('before-write')
      file = await open(temp, 'wx', 0o600)
      await file.writeFile(JSON.stringify(journal))
      await file.sync()
      await file.close()
      file = undefined
      await persistenceFault?.('before-rename')
      await rename(temp, path)
      await persistenceFault?.('after-rename')
      if (process.platform !== 'win32') {
        const dir = await open(userData, 'r')
        try {
          await dir.sync()
        } finally {
          await dir.close()
        }
      }
      journals.set(journal.operationId, journal)
    } catch (error) {
      journals.delete(journal.operationId)
      try {
        await load(journal.operationId)
      } catch {
        // The disk record remains the only recovery authority.
      }
      throw error
    } finally {
      await file?.close().catch(() => undefined)
      await unlink(temp).catch(() => {})
    }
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
    let journal: Journal
    try {
      journal = JSON.parse(raw) as Journal
    } catch {
      throw new Error('Local upload recovery record is invalid; refusing to continue.')
    }
    if (
      !journal ||
      typeof journal !== 'object' ||
      Array.isArray(journal) ||
      journal.version !== 1 ||
      journal.operationId !== operationId ||
      !Number.isSafeInteger(journal.createdAt) ||
      journal.createdAt < 0 ||
      typeof journal.bindingRevision !== 'string' ||
      !journal.bindingRevision ||
      journal.bindingRevision.length > 512 ||
      typeof journal.remote !== 'string' ||
      !journal.remote ||
      journal.remote.length > 512 ||
      !journal.target ||
      typeof journal.target.expectedAccountSub !== 'string' ||
      !journal.target.expectedAccountSub ||
      typeof journal.target.calendarId !== 'string' ||
      !journal.target.calendarId ||
      typeof journal.target.eventId !== 'string' ||
      !journal.target.eventId ||
      typeof journal.name !== 'string' ||
      !journal.name ||
      basename(journal.name) !== journal.name ||
      typeof journal.mimeType !== 'string' ||
      !journal.mimeType ||
      !Number.isSafeInteger(journal.size) ||
      journal.size < 0 ||
      journal.size > LIMIT ||
      !/^[a-f0-9]{64}$/.test(journal.checksum) ||
      !/^[a-f0-9]{32}$/.test(journal.md5Checksum) ||
      (journal.driveId !== undefined && !isDriveFileId(journal.driveId)) ||
      (journal.cancelled !== undefined && typeof journal.cancelled !== 'boolean') ||
      (journal.attachment !== undefined &&
        (!journal.attachment ||
          typeof journal.attachment !== 'object' ||
          !Array.isArray(journal.attachment.attachments) ||
          !Array.isArray(journal.attachment.sharing) ||
          !['attached', 'failed', 'unknown'].includes(journal.attachment.attachmentStatus))) ||
      (journal.phase === 'staged' && journal.upload !== 'not-started') ||
      (journal.phase === 'dispatching' && journal.upload !== 'possible') ||
      (['uploaded', 'attaching', 'complete'].includes(journal.phase) &&
        journal.upload !== 'confirmed') ||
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

  async function chooseImpl(
    remote: string,
    target: EventAttachmentTarget,
    pick: () => Promise<string | null>,
    bindingRevision: string,
    validate: () => Promise<void>,
  ): Promise<{ operationId: string; name: string; size: number; mimeType: string } | null> {
    if (retired) throw new Error('Google file uploads are no longer available.')
    const key = targetKey(target, remote)
    if (picking.has(key) || busy.has(key))
      throw new Error('A local file operation is already in progress for this event.')
    picking.add(key)
    try {
      await validate()
      if (retired) throw new Error('Google file uploads are no longer available.')
      const selectedPath = await untilActive(pick())
      if (retired) throw new Error('Google file uploads are no longer available.')
      await validate()
      if (selectedPath === null) return null
      let canonicalPath: string
      try {
        canonicalPath = await realpath(selectedPath)
      } catch {
        throw new Error('The selected file is unavailable.')
      }
      await validate()
      if (retired) throw new Error('Google file uploads are no longer available.')
      if (secretPath(selectedPath) || secretPath(canonicalPath))
        throw new Error('Secret and machine-local files cannot be uploaded.')
      let handle
      try {
        handle = await open(
          selectedPath,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        )
      } catch {
        throw new Error('Could not open the selected file safely.')
      }
      try {
        const before = await handle.stat()
        if (!before.isFile()) throw new Error('Choose a regular file.')
        const canonicalStat = await stat(canonicalPath)
        if (before.dev !== canonicalStat.dev || before.ino !== canonicalStat.ino)
          throw new Error('The selected file changed while it was being staged.')
        if (before.size > LIMIT) throw new Error('Choose a file no larger than 5,000,000 bytes.')
        const buffer = Buffer.alloc(Math.min(LIMIT + 1, before.size + 1))
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
          if (bytesRead === 0) break
          offset += bytesRead
        }
        if (offset > LIMIT) throw new Error('Choose a file no larger than 5,000,000 bytes.')
        const bytes = buffer.subarray(0, offset)
        const after = await handle.stat()
        await validate()
        if (retired) throw new Error('Google file uploads are no longer available.')
        const canonicalAfter = await stat(canonicalPath)
        if (before.dev !== canonicalAfter.dev || before.ino !== canonicalAfter.ino)
          throw new Error('The selected file changed while it was being staged.')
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
          remote,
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
        await validate()
        if (retired) throw new Error('Google file uploads are no longer available.')
        for (const [priorId, prior] of staged) {
          if (targetKey(prior.journal.target, prior.journal.remote) === key) {
            staged.delete(priorId)
            await prior.close()
          }
        }
        staged.set(operationId, { journal, bytes, close: () => handle.close() })
        return { operationId, name, size: bytes.length, mimeType: journal.mimeType }
      } catch (error) {
        await handle.close()
        throw error
      }
    } finally {
      picking.delete(key)
    }
  }

  function choose(
    remote: string,
    target: EventAttachmentTarget,
    pick: () => Promise<string | null>,
    bindingRevision: string,
    validate: () => Promise<void>,
  ): Promise<{ operationId: string; name: string; size: number; mimeType: string } | null> {
    const work = untilActive(chooseImpl(remote, target, pick, bindingRevision, validate))
    inFlight.add(work)
    void work.finally(() => inFlight.delete(work)).catch(() => undefined)
    return work
  }

  async function submitImpl(
    remote: string,
    operationId: string,
    target: EventAttachmentTarget,
    api: GoogleApi,
    validate: () => Promise<void>,
    validateDrive: () => Promise<void>,
    bindingRevision: string,
    requestSignal?: AbortSignal,
  ): Promise<LocalEventUploadStatus> {
    if (retired) throw new Error('Google file uploads are no longer available.')
    const key = targetKey(target, remote)
    if (busy.has(key))
      throw new Error('A local file operation is already in progress for this event.')
    busy.add(key)
    const controller = new AbortController()
    controllers.set(operationId, controller)
    const signal = requestSignal
      ? AbortSignal.any([requestSignal, controller.signal])
      : controller.signal
    let uploadResponseReceived = false
    let dispatchReservationAttempted = false
    let dispatchReservationPersisted = false
    try {
      let journal = await load(operationId)
      if (
        !journal ||
        journal.remote !== remote ||
        targetKey(journal.target, journal.remote) !== key ||
        journal.bindingRevision !== bindingRevision
      )
        throw new Error(
          'This selection belongs to an earlier Google connection. Choose the file again.',
        )
      if (journal.upload === 'possible')
        return status({ ...journal, phase: 'unknown', upload: 'unknown' })
      if (journal.upload === 'unknown')
        return (await statusFor(remote, target, api, validate, validateDrive)) ?? status(journal)
      if (journal.upload === 'confirmed') {
        return journal.attachment
          ? status(journal)
          : ((await statusFor(remote, target, api, validate, validateDrive)) ?? status(journal))
      }
      const payload = staged.get(operationId)
      if (!payload) throw new Error('This selection is no longer available. Choose the file again.')
      await validateDrive()
      const calendar = await eventAttachments(api, target, validate, signal)
      if (!calendar.canAttach)
        throw new Error(calendar.reason ?? 'This event cannot accept attachments.')
      if (calendar.attachments.length >= 25)
        throw new Error('Google Calendar supports at most 25 attachments.')
      const generated = await api.get<{ ids?: string[] }>(
        `${DRIVE}/generateIds`,
        { count: '1' },
        validateDrive,
        { signal },
      )
      const driveId = generated.ids?.[0]
      if (!isDriveFileId(driveId))
        throw new Error('Google did not provide a valid Drive file ID; nothing was uploaded.')
      journal = { ...journal, driveId, phase: 'dispatching', upload: 'possible' }
      dispatchReservationAttempted = true
      await persist(journal)
      dispatchReservationPersisted = true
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
      const answer = await api.postBinary<{ id?: string; size?: string; md5Checksum?: string }>(
        `${UPLOAD}?uploadType=multipart&ignoreDefaultVisibility=true&supportsAllDrives=false&fields=id,size,md5Checksum`,
        body,
        `multipart/related; boundary=${boundary}`,
        validateDrive,
        { signal },
      )
      uploadResponseReceived = true
      await payload.close()
      staged.delete(operationId)
      if (
        !answer ||
        answer.id !== driveId ||
        answer.size !== String(journal.size) ||
        answer.md5Checksum !== journal.md5Checksum
      ) {
        journal = {
          ...journal,
          phase: 'unknown',
          upload: 'unknown',
          cancelled: cancelRequested.has(operationId),
        }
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
      journal = {
        ...journal,
        phase: 'complete',
        attachment,
        cancelled: cancelRequested.has(operationId),
      }
      await persist(journal)
      return status(journal)
    } catch (error) {
      const journal = await load(operationId).catch(() => null)
      if (
        journal?.upload === 'not-started' &&
        (cancelRequested.has(operationId) || dispatchReservationAttempted)
      ) {
        await staged.get(operationId)?.close()
        staged.delete(operationId)
        try {
          await persist({
            ...journal,
            phase: 'unknown',
            upload: 'not-started',
            cancelled: true,
          })
        } catch {
          journals.set(operationId, { ...journal, phase: 'unknown', upload: 'unknown' })
          throw new Error('Local upload storage is uncertain; this selection is blocked.')
        }
      }
      if (journal?.upload === 'possible') {
        if (isUncertainGoogleWrite(error) || uploadResponseReceived) {
          const uncertain = {
            ...journal,
            phase: 'unknown' as const,
            upload: 'unknown' as const,
            cancelled: cancelRequested.has(operationId),
          }
          await persist(uncertain)
          const payload = staged.get(operationId)
          await payload?.close()
          staged.delete(operationId)
          return status(uncertain)
        }
        const cancelled = cancelRequested.has(operationId)
        if (cancelled) {
          await staged.get(operationId)?.close()
          staged.delete(operationId)
          await persist({
            ...journal,
            driveId: undefined,
            phase: 'unknown',
            upload: 'not-started',
            cancelled: true,
          })
        } else if (dispatchReservationAttempted && !dispatchReservationPersisted) {
          const uncertain = { ...journal, phase: 'unknown' as const, upload: 'unknown' as const }
          try {
            await persist(uncertain)
          } catch {
            journals.set(operationId, uncertain)
            await staged.get(operationId)?.close()
            staged.delete(operationId)
            throw new Error('Local upload storage is uncertain; this selection is blocked.')
          }
        } else {
          await persist({ ...journal, driveId: undefined, phase: 'staged', upload: 'not-started' })
        }
      }
      if (journal?.upload === 'confirmed') {
        const partial = {
          ...journal,
          phase: 'uploaded' as const,
          cancelled: cancelRequested.has(operationId),
        }
        await persist(partial)
        return status(partial)
      }
      throw error
    } finally {
      busy.delete(key)
      controllers.delete(operationId)
      cancelRequested.delete(operationId)
    }
  }

  function submit(
    remote: string,
    operationId: string,
    target: EventAttachmentTarget,
    api: GoogleApi,
    validate: () => Promise<void>,
    validateDrive: () => Promise<void>,
    bindingRevision: string,
    requestSignal?: AbortSignal,
  ): Promise<LocalEventUploadStatus> {
    const work = submitImpl(
      remote,
      operationId,
      target,
      api,
      validate,
      validateDrive,
      bindingRevision,
      requestSignal,
    )
    inFlight.add(work)
    void work.finally(() => inFlight.delete(work)).catch(() => undefined)
    return work
  }

  async function statusFor(
    remote: string,
    target: EventAttachmentTarget,
    api: GoogleApi,
    validate: () => Promise<void>,
    validateDrive: () => Promise<void>,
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
          entry !== null &&
          entry.remote === remote &&
          targetKey(entry.target, entry.remote) === targetKey(target, remote),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!journal) return null
    let current = journal
    const active = busy.has(targetKey(target, remote))
    if (active) return status(current, undefined, undefined, true)
    if (current.upload === 'possible') {
      current = { ...current, phase: 'unknown', upload: 'unknown' }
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
      } catch (error) {
        /* 404 and other failures do not prove the upload did not happen. */
        if (googleReconnectNeeded(error))
          return status(current, null, 'Reconnect Google to check whether the file reached Drive.')
      }
    }
    if (current.upload === 'confirmed' && current.driveId) {
      try {
        const accessCheck = await checkEventFileAccess(
          api,
          current.target,
          [current.driveId],
          validate,
          { receipts, validateDrive },
        )
        return status(current, undefined, accessCheck.message, false, accessCheck)
      } catch (error) {
        const reconnect = googleReconnectNeeded(error)
        const accessCheck: AttachEventFilesResult = {
          attachments: [],
          attachmentStatus: 'unknown',
          sharing: [],
          message: reconnect
            ? 'Reconnect Google, then retry the read-only Calendar and Drive access check.'
            : 'The read-only Calendar and Drive check failed; retry it before continuing.',
          ...(reconnect ? { reconnect: true } : {}),
        }
        return status(current, undefined, accessCheck.message, false, accessCheck)
      }
    }
    return status(current)
  }

  async function cancel(remote: string, operationId: string, target: EventAttachmentTarget) {
    const journal = await load(operationId)
    if (
      !journal ||
      journal.remote !== remote ||
      targetKey(journal.target, journal.remote) !== targetKey(target, remote)
    )
      return
    const controller = controllers.get(operationId)
    if (controller) {
      cancelRequested.add(operationId)
      controller.abort(new Error('Local upload cancelled.'))
      return
    }
    if (journal.upload === 'not-started') {
      const payload = staged.get(operationId)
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
    messageOverride?: string,
    pendingOverride?: boolean,
    accessCheck?: AttachEventFilesResult,
  ): LocalEventUploadStatus {
    return {
      operationId: journal.operationId,
      name: journal.name,
      size: journal.size,
      upload: journal.upload,
      phase: journal.phase,
      pending: pendingOverride ?? false,
      cancelled:
        journal.cancelled === true ||
        (journal.upload === 'not-started' && journal.phase === 'unknown'),
      reconnect: messageOverride?.startsWith('Reconnect') ?? false,
      attachment: journal.attachment ?? null,
      driveUrl,
      ...(accessCheck ? { accessCheck } : {}),
      message:
        messageOverride ??
        (journal.upload === 'unknown'
          ? 'Google may have received this file. Check Drive; this operation will not upload it again.'
          : journal.upload === 'confirmed' && journal.attachment?.attachmentStatus !== 'attached'
            ? 'The file is in Drive, but Calendar attachment was not confirmed. Add the existing file from Drive.'
            : journal.upload === 'confirmed' && journal.attachment?.attachmentStatus === 'attached'
              ? journal.attachment.sharingComplete
                ? 'The file was uploaded and attached; guest access was confirmed under the existing private sharing rules.'
                : 'The file was uploaded and attached; some guest access remains unconfirmed.'
              : journal.upload === 'not-started' && journal.phase === 'unknown'
                ? 'The upload was cancelled before dispatch; no file was sent.'
                : journal.upload === 'not-started'
                  ? 'The staged selection is ready to upload.'
                  : null),
    }
  }

  const sanitized = (error: unknown): Error => {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      typeof error.code === 'string' &&
      (/^E[A-Z0-9_]+$/.test(error.code) || /^ERR_/.test(error.code) || error.code === 'ABORT_ERR')
    )
      return new Error('Local upload storage is unavailable.')
    return error instanceof Error ? error : new Error('Local file operation failed.')
  }

  async function dispose() {
    if (retired) return
    retired = true
    activation.abort()
    for (const controller of controllers.values())
      controller.abort(new Error('Google plugin stopped.'))
    await Promise.all([...inFlight].map((work) => work.catch(() => undefined)))
    await Promise.all([...staged.values()].map(({ close }) => close().catch(() => undefined)))
    staged.clear()
  }

  return {
    choose: (...args: Parameters<typeof choose>) =>
      choose(...args).catch((error) => {
        throw sanitized(error)
      }),
    submit: (...args: Parameters<typeof submit>) =>
      submit(...args).catch((error) => {
        throw sanitized(error)
      }),
    status: (...args: Parameters<typeof statusFor>) =>
      statusFor(...args).catch((error) => {
        throw sanitized(error)
      }),
    cancel: (...args: Parameters<typeof cancel>) =>
      cancel(...args).catch((error) => {
        throw sanitized(error)
      }),
    dispose,
  }
}
