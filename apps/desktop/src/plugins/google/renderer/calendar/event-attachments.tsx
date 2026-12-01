import { useEffect, useId, useRef, useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { atom, useAtomValue, useStore } from 'jotai'
import { ExternalLinkIcon, PlusIcon } from 'lucide-react'
import { DRIVE_SHORTCUT_MIME, isDriveFileId } from '../../shared/drive-files'
import {
  ATTACHMENT_LIMIT,
  type AttachEventFilesResult,
  type EventAttachment,
  type EventAttachments as AttachmentList,
  type EventAttachmentTarget,
} from '../../shared/event-attachments'
import { googleAccountRevisionAtom, useGoogleAccount } from '../account'
import { googleCap } from '../google-cap'
import { attachmentConsentNeeded, messageOf } from '../google-errors'
import {
  AttachmentOutcome,
  type AttachmentSubmission,
  type AttachmentAccessCheck,
} from './attachment-outcome'
import { DriveFilesDialog, type DriveFileChoice } from './drive-files-dialog'

type Read = { data: AttachmentList } | { error: unknown }
interface Recovery {
  submission: AttachmentSubmission | null
  accessCheck: AttachmentAccessCheck | null
  unconfirmedFiles: DriveFileChoice[]
  pending?: 'submit' | 'check'
  checkError: { cause: unknown; files: readonly DriveFileChoice[] } | null
}

// Settings parks Calendar and unmounts the card content. Keep only recovery,
// not the open picker or its unsubmitted selection, in the window's store.
const recoveryAtom = atom(new Map<string, Recovery>())

function reconcileAccess(
  result: AttachEventFilesResult,
  previous: AttachmentSubmission | AttachmentAccessCheck | null,
) {
  const files = result.attachmentsVerified
    ? new Set(driveAttachments(result.attachments).map(({ id }) => id))
    : null
  const guests = result.guestsChecked && new Set(result.guestsChecked)
  const relevant = ({ fileId, guest }: AttachEventFilesResult['sharing'][number]) =>
    (!files || files.has(fileId)) && (!guests || guests.has(guest))
  const sharing = result.sharing.filter(relevant)
  // An incomplete read cannot establish that an uncertain grant failed. Keep
  // that history separate from current results; main owns the durable barrier.
  const priorSharing: AttachEventFilesResult['sharing'] = []
  if (previous && (!files || !guests)) {
    const earlier = 'priorSharing' in previous ? previous.priorSharing : []
    const previousFiles = previous.result.attachmentsVerified
      ? new Set(driveAttachments(previous.result.attachments).map(({ id }) => id))
      : null
    const previousGuests = previous.result.guestsChecked
    for (const row of [...earlier, ...previous.result.sharing]) {
      if (
        row.status !== 'unknown' ||
        !relevant(row) ||
        previousFiles?.has(row.fileId) === false ||
        previousGuests?.includes(row.guest) === false
      )
        continue
      const index = sharing.findIndex(
        ({ fileId, guest }) => fileId === row.fileId && guest === row.guest,
      )
      if (index !== -1 && sharing[index]?.status !== 'failed') continue
      if (index !== -1) sharing.splice(index, 1)
      priorSharing.push(row)
    }
  }
  return { result: { ...result, sharing }, priorSharing }
}

function driveAttachments(attachments: AttachmentList['attachments']): DriveFileChoice[] {
  const files = new Map<string, DriveFileChoice>()
  for (const { fileId, title, mimeType } of attachments) {
    // Calendar supplies a resolved Drive ID. Do not extract IDs from links.
    if (isDriveFileId(fileId) && mimeType !== DRIVE_SHORTCUT_MIME) {
      files.set(fileId, { id: fileId, name: title })
    }
  }
  return [...files.values()]
}

/** The caller keys this section by the vault, account, calendar and event. */
export function EventAttachments({
  remote,
  target,
  eventTitle,
  onOpenExternal,
  onOpenConnections,
  openCalendar,
}: {
  remote: string
  target: EventAttachmentTarget
  eventTitle: string
  onOpenExternal: (url: string) => void
  onOpenConnections: () => void
  openCalendar: () => void
}) {
  const { expectedAccountSub, calendarId, eventId } = target
  const {
    account,
    currentSub,
    loading: accountLoading,
    readError: accountReadError,
  } = useGoogleAccount()
  const currentAccount = currentSub === expectedAccountSub && !accountLoading && !accountReadError
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const store = useStore()
  const key = JSON.stringify([remote, expectedAccountSub, calendarId, eventId])
  const recovery = useAtomValue(recoveryAtom).get(key)
  const submission = recovery?.submission ?? null
  const accessCheck = recovery?.accessCheck ?? null
  const busy = recovery?.pending === 'submit'
  const checking = recovery?.pending === 'check'
  const checkError = recovery?.checkError ?? null
  const saveRecovery = (next: Recovery) => {
    store.set(recoveryAtom, (previous) => new Map(previous).set(key, next))
  }
  // Guard against a second click or another view of the same event, including
  // while the original card is hidden and the request is still in flight.
  const canStart = () => !recovery?.pending && store.get(recoveryAtom).get(key) === recovery

  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const [snapshot, setSnapshot] = useState<{
    read: Read
    submission: AttachmentSubmission | null
    accessCheck: AttachmentAccessCheck | null
    checkError: Recovery['checkError']
    accountRevision: number
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState<'pick' | 'revise' | null>(null)
  const [localSelection, setLocalSelection] = useState<{
    operationId: string
    name: string
    size: number
    mimeType: string
  } | null>(null)
  const [localResult, setLocalResult] = useState<{
    operationId: string
    name: string
    size: number
    upload: 'not-started' | 'possible' | 'confirmed' | 'unknown'
    attachment?: AttachEventFilesResult | null
    driveUrl: string | null
    message: string | null
  } | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

  useEffect(() => {
    if (!currentAccount) return
    let current = true
    void googleCap.localEventFileStatus(remote, { expectedAccountSub, calendarId, eventId }).then(
      (status) => {
        if (current && status) setLocalResult(status)
      },
      () => undefined,
    )
    const accept = (read: Read) => {
      if (current) setSnapshot({ read, submission, accessCheck, checkError, accountRevision })
    }
    void googleCap.eventAttachments(remote, { expectedAccountSub, calendarId, eventId }).then(
      (data) => accept({ data }),
      (error: unknown) => accept({ error }),
    )
    return () => {
      current = false
    }
  }, [
    remote,
    expectedAccountSub,
    calendarId,
    eventId,
    revision,
    submission,
    accessCheck,
    checkError,
    currentAccount,
    accountRevision,
  ])

  const chooseLocal = async () => {
    if (!canStart() || !data?.canAttach || localBusy) return
    setLocalBusy(true)
    try {
      const selection = await googleCap.chooseLocalEventFile(remote, target)
      if (selection) setLocalSelection(selection)
    } catch (error) {
      setLocalResult({
        operationId: '',
        name: '',
        size: 0,
        upload: 'not-started',
        attachment: null,
        driveUrl: null,
        message: messageOf(error, 'The local file could not be staged.'),
      })
    } finally {
      setLocalBusy(false)
    }
  }
  const submitLocal = async () => {
    if (!localSelection || localBusy || !canStart()) return
    setLocalBusy(true)
    try {
      const result = await googleCap.submitLocalEventFile(remote, {
        ...target,
        operationId: localSelection.operationId,
      })
      setLocalResult(result)
      setLocalSelection(null)
      reload()
    } catch (error) {
      const recovery = await googleCap.localEventFileStatus(remote, target).catch(() => null)
      setLocalResult(
        recovery ?? {
          operationId: localSelection.operationId,
          name: localSelection.name,
          size: localSelection.size,
          upload: 'unknown',
          attachment: null,
          driveUrl: null,
          message: messageOf(error, 'The upload outcome could not be confirmed.'),
        },
      )
      setLocalSelection(null)
    } finally {
      setLocalBusy(false)
    }
  }
  const checkLocal = async () => {
    if (localBusy || !currentAccount) return
    setLocalBusy(true)
    try {
      const result = await googleCap.localEventFileStatus(remote, target)
      if (result) setLocalResult(result)
    } catch (error) {
      setLocalResult((previous) =>
        previous
          ? {
              ...previous,
              message: messageOf(error, 'Could not check the upload status.'),
            }
          : null,
      )
    } finally {
      setLocalBusy(false)
    }
  }

  const reload = () => {
    setSnapshot(null)
    setRevision((previous) => previous + 1)
  }
  // Only a fresh Calendar read can re-enable confirmation after an attempt or
  // when a connection is refreshed. The outcome itself isn't the live list.
  const read =
    currentAccount &&
    snapshot?.submission === submission &&
    snapshot.accessCheck === accessCheck &&
    snapshot.checkError === checkError &&
    snapshot.accountRevision === accountRevision
      ? snapshot.read
      : null
  const data = read && 'data' in read ? read.data : null
  const readError = read && 'error' in read ? read : null
  const existingFiles = driveAttachments(data?.attachments ?? [])
  const attachedIds = new Set(existingFiles.map(({ id }) => id))
  const slots = Math.max(0, ATTACHMENT_LIMIT - (data?.attachments.length ?? 0))
  const unconfirmedFiles = recovery?.unconfirmedFiles ?? []
  const unconfirmedIds = new Set(unconfirmedFiles.map(({ id }) => id))
  const unavailable = (id: string) => attachedIds.has(id) || unconfirmedIds.has(id)
  const canSubmit = data?.canAttach === true && !recovery?.pending
  const refused = submission?.result.attachmentStatus === 'failed'
  const latest = accessCheck ?? (refused ? null : submission)
  // Prefer the fresh Calendar set for checks. Without it, recover using IDs
  // Calendar supplied earlier or IDs the user explicitly submitted for an uncertain write.
  const knownFiles = data ? existingFiles : driveAttachments(latest?.result.attachments ?? [])
  const fallbackFiles =
    data || latest?.result.attachmentsVerified ? unconfirmedFiles : (latest?.files ?? [])
  const filesToCheck = (knownFiles.length > 0 ? knownFiles : fallbackFiles).slice(
    0,
    ATTACHMENT_LIMIT,
  )
  const actual =
    data?.attachments ??
    (!checkError && latest?.result.attachmentsVerified ? latest.result.attachments : null)
  const calendar = actual && {
    driveIds: data ? attachedIds : new Set(driveAttachments(actual).map(({ id }) => id)),
    live: data !== null,
    hasUnidentifiedLinks: actual.some(hasUnidentifiedLink),
  }
  const revisable = refused ? submission.files.filter(({ id }) => !unavailable(id)) : []
  const confirm = async (files: DriveFileChoice[]) => {
    if (
      !canStart() ||
      !canSubmit ||
      files.length === 0 ||
      files.length > ATTACHMENT_LIMIT ||
      files.length > slots ||
      files.some(({ id }) => unavailable(id))
    )
      return
    saveRecovery({ submission, accessCheck, unconfirmedFiles, pending: 'submit', checkError })
    let result: AttachEventFilesResult
    try {
      // A refused preflight returns a definite failure, so users may choose
      // to confirm again once the event is re-read and still eligible.
      result = await googleCap.attachEventFiles(remote, {
        ...target,
        fileIds: files.map(({ id }) => id),
      })
    } catch (error) {
      // A rejected call may have lost the reply after sending the write.
      result = {
        attachments: [],
        attachmentStatus: 'unknown',
        calendarWriteStatus: 'unknown',
        attachmentsVerified: false,
        sharing: [],
        message: messageOf(error, 'Google did not return an attachment result.'),
        reconnect: attachmentConsentNeeded(error),
      }
    }
    setDialog(null)
    saveRecovery({
      submission: { files, result },
      accessCheck: null,
      // A fresh list cannot attribute an attachment to a lost write. Keep
      // this guard per file across unrelated adds and read-only checks.
      unconfirmedFiles:
        result.calendarWriteStatus === 'unknown'
          ? [...unconfirmedFiles, ...files]
          : unconfirmedFiles,
      checkError: null,
    })
  }

  const check = async (files: readonly DriveFileChoice[]) => {
    if (!files.length || !currentAccount || !canStart()) return
    saveRecovery({ submission, accessCheck, unconfirmedFiles, pending: 'check', checkError })
    try {
      const result = await googleCap.checkEventFileAccess(remote, {
        ...target,
        fileIds: files.map(({ id }) => id),
      })
      saveRecovery({
        submission,
        accessCheck: { files, ...reconcileAccess(result, accessCheck ?? submission) },
        unconfirmedFiles,
        checkError: null,
      })
    } catch (error) {
      // A Drive refusal leaves Calendar readable. Refresh its list even when
      // the access call could not return a Calendar snapshot at all.
      saveRecovery({
        submission,
        accessCheck,
        unconfirmedFiles,
        checkError: { cause: error, files },
      })
    }
  }

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} ref={heading} tabIndex={-1} className="text-sm font-medium">
          Attachments
        </h3>
        {data?.canAttach && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canSubmit || localBusy}
            onClick={() => void chooseLocal()}
          >
            Choose local file
          </Button>
        )}
        {data?.canAttach && data.attachments.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canSubmit || slots === 0}
            onClick={(event) => {
              trigger.current = event.currentTarget
              setDialog('pick')
            }}
          >
            <PlusIcon aria-hidden="true" />
            Add from Drive
          </Button>
        )}
        {!submission && !accessCheck && !checkError && filesToCheck.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || checking}
            onClick={() => void check(filesToCheck)}
          >
            Check guest access
          </Button>
        )}
      </div>
      {!read && <Skeleton className="h-7 w-full" role="status" aria-label="Loading attachments" />}
      {readError && (
        <div className="flex flex-col items-start gap-2">
          <ErrorState
            compact
            title="Could not load attachments"
            message={messageOf(readError.error, 'Google did not return the event attachments.')}
            onRetry={reload}
          />
          {attachmentConsentNeeded(readError.error) && (
            <Button type="button" size="sm" variant="outline" onClick={onOpenConnections}>
              Open Connections
            </Button>
          )}
        </div>
      )}
      {data &&
        (data.attachments.length ? (
          <ul className="flex flex-col gap-1">
            {data.attachments.map((attachment, index) => (
              <AttachmentRow
                key={JSON.stringify([attachment.fileId, attachment.fileUrl, index])}
                attachment={attachment}
                onOpenExternal={onOpenExternal}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No attachments"
            action={
              data.canAttach
                ? undefined
                : { label: 'View event in Google Calendar', onClick: openCalendar }
            }
          >
            {data.canAttach && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canSubmit}
                onClick={(event) => {
                  trigger.current = event.currentTarget
                  setDialog('pick')
                }}
              >
                Add from Drive
              </Button>
            )}
          </EmptyState>
        ))}
      {localBusy && (
        <p role="status" className="text-muted-foreground text-sm">
          Working with the selected file…
        </p>
      )}
      {localResult?.message && (
        <Alert variant={localResult.upload === 'unknown' ? 'destructive' : 'default'}>
          <AlertTitle>
            {localResult.upload === 'unknown' ? 'Upload outcome is unknown' : 'Local file result'}
          </AlertTitle>
          <AlertDescription>
            <p>{localResult.message}</p>
            {localResult.attachment && (
              <p>
                Calendar attachment: {localResult.attachment.attachmentStatus}; guest sharing:{' '}
                {localResult.attachment.sharingComplete ? 'confirmed' : 'incomplete or unknown'}.
              </p>
            )}
            {localResult.name && (
              <p>
                {localResult.name} · {localResult.size.toLocaleString()} bytes
              </p>
            )}
            {localResult.driveUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenExternal(localResult.driveUrl!)}
              >
                Open in Drive
              </Button>
            )}
            {localResult.upload === 'unknown' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={localBusy}
                onClick={() => void checkLocal()}
              >
                Check upload status
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {data?.canAttach && slots === 0 && (
        <p className="text-muted-foreground text-xs">
          This event has no remaining attachment slots.
        </p>
      )}
      {data?.canAttach === false && (
        <p className="text-muted-foreground text-xs">
          {data.reason ?? 'You can’t add files to this event.'}
        </p>
      )}
      {busy && !dialog && (
        <p role="status" className="text-muted-foreground text-sm">
          Waiting for Google to confirm attachments and guest access…
        </p>
      )}
      {checking && (
        <p role="status" className="text-muted-foreground text-sm">
          Checking guest access without sharing or emailing guests…
        </p>
      )}
      {checkError && (
        <Alert variant="destructive">
          <AlertTitle>Could not check guest access</AlertTitle>
          <AlertDescription>
            <p>{messageOf(checkError.cause, 'Google did not return the guest access result.')}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!currentAccount || checking}
                onClick={() => void check(filesToCheck.length ? filesToCheck : checkError.files)}
              >
                Retry check
              </Button>
              {attachmentConsentNeeded(checkError.cause) && (
                <Button type="button" variant="outline" size="sm" onClick={onOpenConnections}>
                  Open Connections
                </Button>
              )}
            </div>
          </AlertDescription>
        </Alert>
      )}
      {(submission || (accessCheck && !checkError)) && (
        <AttachmentOutcome
          submission={submission}
          accessCheck={accessCheck}
          checkFailed={checkError !== null}
          calendar={calendar}
          canCheck={currentAccount && !recovery?.pending}
          onCheck={
            !checkError && filesToCheck.length > 0 ? () => void check(filesToCheck) : undefined
          }
          onRevise={
            canSubmit && slots > 0 && revisable.length > 0
              ? (button) => {
                  trigger.current = button
                  setDialog('revise')
                }
              : undefined
          }
          onOpenConnections={onOpenConnections}
        />
      )}
      <Dialog
        open={localSelection !== null}
        onOpenChange={(open) => {
          if (!open && localSelection) {
            void googleCap.cancelLocalEventFile(remote, {
              ...target,
              operationId: localSelection.operationId,
            })
            setLocalSelection(null)
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Upload and attach this file?</DialogTitle>
            <DialogDescription>
              {localSelection && (
                <>
                  <strong>{localSelection.name}</strong> · {localSelection.size.toLocaleString()}{' '}
                  bytes will be uploaded to Drive and attached to <strong>{eventTitle}</strong>{' '}
                  using <strong>{account?.email ?? 'the connected Google account'}</strong>.{' '}
                  Existing private guest access will be checked; no public access is added.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (localSelection)
                  void googleCap.cancelLocalEventFile(remote, {
                    ...target,
                    operationId: localSelection.operationId,
                  })
                setLocalSelection(null)
              }}
            >
              {localBusy ? 'Stop remaining work' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={localBusy || !canSubmit}
              onClick={() => void submitLocal()}
            >
              Upload and attach
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {dialog && data && (
        <DriveFilesDialog
          remote={remote}
          target={target}
          eventTitle={eventTitle}
          attachedIds={attachedIds}
          unconfirmedIds={unconfirmedIds}
          slots={slots}
          initialFiles={dialog === 'revise' ? revisable : undefined}
          busy={busy}
          canSubmit={canSubmit}
          onConfirm={(files) => void confirm(files)}
          onClose={() => setDialog(null)}
          onRestoreFocus={() =>
            (trigger.current?.isConnected ? trigger.current : heading.current)?.focus()
          }
          onOpenConnections={onOpenConnections}
        />
      )}
    </section>
  )
}

const isWebLink = (url: string) => /^https?:\/\//i.test(url) && URL.canParse(url)

function hasUnidentifiedLink({ fileId, fileUrl }: EventAttachment) {
  return !isDriveFileId(fileId) && isWebLink(fileUrl)
}

function AttachmentRow({
  attachment,
  onOpenExternal,
}: {
  attachment: EventAttachment
  onOpenExternal: (url: string) => void
}) {
  const { title, fileUrl } = attachment
  const name = title || 'Untitled attachment'
  return (
    <li className="min-w-0 wrap-break-word">
      {isWebLink(fileUrl) ? (
        <Button type="button" variant="text" size="inline" onClick={() => onOpenExternal(fileUrl)}>
          <span className="min-w-0 text-start wrap-break-word">{name}</span>
          <ExternalLinkIcon className="icon-sm" aria-hidden="true" />
        </Button>
      ) : (
        name
      )}
      {hasUnidentifiedLink(attachment) && (
        <p className="text-muted-foreground text-xs">
          Calendar did not provide a Drive file ID for this link. Holi can’t check guest access to
          it.
        </p>
      )}
    </li>
  )
}
