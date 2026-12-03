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
import { useErrorToast } from '../use-error-toast'
import {
  AttachmentOutcome,
  type AttachmentSubmission,
  type AttachmentAccessCheck,
  FailedMark,
} from './attachment-outcome'
import { DriveFilesDialog, type DriveFileChoice } from './drive-files-dialog'

type Read = { data: AttachmentList } | { error: unknown }
interface Recovery {
  submission: AttachmentSubmission | null
  accessCheck: AttachmentAccessCheck | null
  unconfirmedFiles: DriveFileChoice[]
  pending?: 'submit' | 'check' | 'local-choose' | 'local-review' | 'local-submit' | 'local-check'
  localStatus?: LocalUploadStatus | null
  localStatusError?: unknown
  checkError: { cause: unknown; files: readonly DriveFileChoice[] } | null
}

type LocalUploadStatus = {
  operationId: string
  name: string
  size: number
  upload: 'not-started' | 'possible' | 'confirmed' | 'unknown'
  attachment?: AttachEventFilesResult | null
  accessCheck?: AttachEventFilesResult
  driveUrl: string | null
  phase: 'staged' | 'dispatching' | 'uploaded' | 'attaching' | 'complete' | 'unknown'
  pending: boolean
  cancelled: boolean
  reconnect: boolean
  message: string | null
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
  const busy = recovery?.pending === 'submit' || recovery?.pending === 'local-submit'
  const checking = recovery?.pending === 'check'
  const localBusy =
    recovery?.pending?.startsWith('local-') === true && recovery.pending !== 'local-review'
  const checkError = recovery?.checkError ?? null
  const saveRecovery = (next: Recovery) => {
    store.set(recoveryAtom, (previous) => new Map(previous).set(key, next))
  }
  const finishLocalPending = (reservation?: Recovery) => {
    const current = store.get(recoveryAtom).get(key)
    if (
      !current?.pending?.startsWith('local-') ||
      current.pending === 'local-review' ||
      (reservation && current !== reservation)
    )
      return
    const { pending: _pending, ...rest } = current
    store.set(recoveryAtom, (previous) => new Map(previous).set(key, rest))
  }
  // Guard against a second click or another view of the same event, including
  // while the original card is hidden and the request is still in flight.
  const canStart = (includeLocalReview = false) =>
    (!recovery?.pending || (includeLocalReview && recovery.pending === 'local-review')) &&
    store.get(recoveryAtom).get(key) === recovery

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
  const localResult = recovery?.localStatus ?? null
  const localFreshAccessCheck = localResult?.accessCheck
    ? {
        files: driveAttachments(localResult.accessCheck.attachments),
        ...reconcileAccess(localResult.accessCheck, accessCheck ?? submission),
      }
    : null
  const localStatusError = recovery?.localStatusError ?? null
  const operationRef = useRef<string | null>(null)
  const cancellingRef = useRef<string | null>(null)
  const currentRevision = useRef(accountRevision)
  const currentAccountRef = useRef(currentAccount)
  currentAccountRef.current = currentAccount
  const mounted = useRef(true)

  useEffect(() => {
    if (!currentAccount) return
    let current = true
    void googleCap.localEventFileStatus(remote, { expectedAccountSub, calendarId, eventId }).then(
      (status) => {
        if (!current || store.get(googleAccountRevisionAtom) !== accountRevision) return
        if (status) {
          const previous = store.get(recoveryAtom).get(key)
          store.set(recoveryAtom, (entries) =>
            new Map(entries).set(key, {
              ...previous,
              submission: previous?.submission ?? null,
              accessCheck: previous?.accessCheck ?? null,
              unconfirmedFiles: previous?.unconfirmedFiles ?? [],
              checkError: previous?.checkError ?? null,
              localStatus: status,
              // A read that succeeded clears an earlier failed one, and its mark.
              localStatusError: null,
            } as Recovery),
          )
        }
      },
      (error: unknown) => {
        if (current && store.get(googleAccountRevisionAtom) === accountRevision) {
          const latest = store.get(recoveryAtom).get(key)
          store.set(recoveryAtom, (previous) =>
            new Map(previous).set(key, {
              ...latest,
              submission: latest?.submission ?? null,
              accessCheck: latest?.accessCheck ?? null,
              unconfirmedFiles: latest?.unconfirmedFiles ?? [],
              checkError: latest?.checkError ?? null,
              localStatus: latest?.localStatus ?? null,
              localStatusError: error,
            }),
          )
        }
      },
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
    store,
    key,
  ])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const operationId = operationRef.current
    if (operationId && currentRevision.current !== accountRevision)
      void googleCap
        .cancelLocalEventFile(remote, {
          expectedAccountSub,
          calendarId,
          eventId,
          operationId,
        })
        .catch(() => undefined)
    if (currentRevision.current !== accountRevision) {
      setLocalSelection(null)
      operationRef.current = null
      const recovery = store.get(recoveryAtom).get(key)
      if (recovery?.pending?.startsWith('local-') && recovery.pending !== 'local-review') {
        const { pending: _pending, ...rest } = recovery
        store.set(recoveryAtom, (previous) =>
          previous.get(key) === recovery ? new Map(previous).set(key, rest) : previous,
        )
      } else if (recovery?.pending === 'local-review') {
        const { pending: _pending, ...rest } = recovery
        store.set(recoveryAtom, (previous) =>
          previous.get(key) === recovery ? new Map(previous).set(key, rest) : previous,
        )
      }
    }
    currentRevision.current = accountRevision
  }, [accountRevision, remote, expectedAccountSub, calendarId, eventId, store, key])

  useEffect(
    () => () => {
      const operationId = operationRef.current
      if (!operationId) return
      void googleCap
        .cancelLocalEventFile(remote, {
          expectedAccountSub,
          calendarId,
          eventId,
          operationId,
        })
        .catch(() => undefined)
      const current = store.get(recoveryAtom).get(key)
      if (current?.pending === 'local-review') {
        const { pending: _pending, ...rest } = current
        store.set(recoveryAtom, (previous) => new Map(previous).set(key, rest))
      }
    },
    [remote, expectedAccountSub, calendarId, eventId, accountRevision, store, key],
  )

  const chooseLocal = async () => {
    if (!currentAccount || !canStart() || !data?.canAttach) return
    saveRecovery({
      submission,
      accessCheck,
      unconfirmedFiles,
      pending: 'local-choose',
      checkError,
      localStatus: localResult,
    })
    const revisionAtStart = accountRevision
    try {
      const selection = await googleCap.chooseLocalEventFile(remote, target)
      if (
        store.get(googleAccountRevisionAtom) !== revisionAtStart ||
        !currentAccountRef.current ||
        !mounted.current
      ) {
        if (selection)
          void googleCap
            .cancelLocalEventFile(remote, { ...target, operationId: selection.operationId })
            .catch(() => undefined)
        finishLocalPending()
        return
      }
      if (selection) {
        operationRef.current = selection.operationId
        if (!mounted.current) {
          operationRef.current = null
          void googleCap
            .cancelLocalEventFile(remote, { ...target, operationId: selection.operationId })
            .catch(() => undefined)
          return
        }
        setLocalSelection(selection)
        saveRecovery({
          submission,
          accessCheck,
          unconfirmedFiles,
          pending: 'local-review',
          checkError,
          localStatus: localResult,
        })
      } else {
        saveRecovery({
          submission,
          accessCheck,
          unconfirmedFiles,
          checkError,
          localStatus: localResult,
        })
      }
    } catch (error) {
      if (store.get(googleAccountRevisionAtom) === revisionAtStart)
        saveRecovery({
          submission,
          accessCheck,
          unconfirmedFiles,
          checkError,
          localStatus: localResult,
          localStatusError: error,
        })
      else finishLocalPending()
    }
  }
  const cancelLocal = async () => {
    if (!localSelection) return
    const selection = localSelection
    if (cancellingRef.current === selection.operationId) return
    cancellingRef.current = selection.operationId
    operationRef.current = null
    setLocalSelection(null)
    const reservation: Recovery = {
      submission,
      accessCheck,
      unconfirmedFiles,
      pending: 'local-check',
      checkError,
      localStatus: localResult,
    }
    saveRecovery(reservation)
    try {
      await googleCap.cancelLocalEventFile(remote, {
        ...target,
        operationId: selection.operationId,
      })
      const status = await googleCap.localEventFileStatus(remote, target)
      if (
        currentAccount &&
        store.get(googleAccountRevisionAtom) === accountRevision &&
        store.get(recoveryAtom).get(key) === reservation
      )
        saveRecovery({ submission, accessCheck, unconfirmedFiles, checkError, localStatus: status })
    } catch (error) {
      if (
        currentAccount &&
        store.get(googleAccountRevisionAtom) === accountRevision &&
        store.get(recoveryAtom).get(key) === reservation
      )
        saveRecovery({
          submission,
          accessCheck,
          unconfirmedFiles,
          checkError,
          localStatus: localResult,
          localStatusError: error,
        })
    } finally {
      if (cancellingRef.current === selection.operationId) cancellingRef.current = null
    }
  }
  const submitLocal = async () => {
    if (!localSelection || !currentAccount || !canStart(true)) return
    const selection = localSelection
    operationRef.current = null
    const revisionAtStart = accountRevision
    saveRecovery({
      submission,
      accessCheck,
      unconfirmedFiles,
      pending: 'local-submit',
      checkError,
      localStatus: localResult,
    })
    try {
      const result = await googleCap.submitLocalEventFile(remote, {
        ...target,
        operationId: selection.operationId,
      })
      if (store.get(googleAccountRevisionAtom) !== revisionAtStart) {
        finishLocalPending()
        return
      }
      saveRecovery({ submission, accessCheck, unconfirmedFiles, checkError, localStatus: result })
      setLocalSelection(null)
      reload()
    } catch (error) {
      if (store.get(googleAccountRevisionAtom) !== revisionAtStart) {
        finishLocalPending()
        return
      }
      const result = await googleCap
        .localEventFileStatus(remote, target)
        .catch((statusError: unknown) => {
          const latest = store.get(recoveryAtom).get(key)
          store.set(recoveryAtom, (previous) =>
            new Map(previous).set(key, {
              ...latest,
              submission: latest?.submission ?? null,
              accessCheck: latest?.accessCheck ?? null,
              unconfirmedFiles: latest?.unconfirmedFiles ?? [],
              checkError: latest?.checkError ?? null,
              localStatus: latest?.localStatus ?? null,
              localStatusError: statusError,
            }),
          )
          return null
        })
      if (store.get(googleAccountRevisionAtom) !== revisionAtStart) {
        finishLocalPending()
        return
      }
      saveRecovery({
        submission,
        accessCheck,
        unconfirmedFiles,
        checkError,
        localStatus: result ?? {
          operationId: selection.operationId,
          name: selection.name,
          size: selection.size,
          upload: 'unknown',
          phase: 'unknown',
          pending: false,
          cancelled: false,
          reconnect: attachmentConsentNeeded(error),
          attachment: null,
          driveUrl: null,
          message: messageOf(error, 'The upload outcome could not be confirmed.'),
        },
      })
      setLocalSelection(null)
    }
  }
  const checkLocal = async () => {
    if (!currentAccount || !canStart()) return
    const revisionAtStart = accountRevision
    const reservation: Recovery = {
      submission,
      accessCheck,
      unconfirmedFiles,
      pending: 'local-check',
      checkError,
      localStatus: localResult,
    }
    saveRecovery(reservation)
    try {
      const result = await googleCap.localEventFileStatus(remote, target)
      if (
        store.get(googleAccountRevisionAtom) !== revisionAtStart ||
        store.get(recoveryAtom).get(key) !== reservation
      )
        return
      const freshAccessCheck = (result as typeof result & { accessCheck?: AttachEventFilesResult })
        .accessCheck
      saveRecovery({
        submission,
        accessCheck: freshAccessCheck
          ? {
              files: driveAttachments(freshAccessCheck.attachments),
              ...reconcileAccess(freshAccessCheck, accessCheck ?? submission),
            }
          : accessCheck,
        unconfirmedFiles,
        checkError,
        localStatus: result,
        localStatusError: null,
      })
    } catch (error) {
      if (
        store.get(googleAccountRevisionAtom) === revisionAtStart &&
        store.get(recoveryAtom).get(key) === reservation
      )
        saveRecovery({
          submission,
          accessCheck,
          unconfirmedFiles,
          checkError,
          localStatus: localResult,
          localStatusError: error,
        })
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
  const canSubmit = currentAccount && data?.canAttach === true && !recovery?.pending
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

  // A failed check is a moment, not a state of the event: it goes up as a toast
  // (docs/ui-system.md, States), and the check control that failed turns
  // destructive until it next succeeds.
  const checkFiles = checkError && !filesToCheck.length ? checkError.files : filesToCheck
  // The outcome holds the check control; without one the header does.
  const outcomeShown = submission !== null || (accessCheck !== null && checkError === null)
  useFailureToast('event-attachments-check', checkError?.cause ?? null, {
    fallback: 'Google did not return the guest access result.',
    retry: () => void check(checkFiles),
    onOpenConnections,
  })
  useFailureToast('event-attachments-local-status', localStatusError, {
    fallback: 'The saved upload status could not be read.',
    retry: () => void checkLocal(),
    onOpenConnections,
  })

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} ref={heading} tabIndex={-1} className="text-sm font-medium">
          Attachments
        </h3>
        {data?.canAttach && (
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground text-xs">Up to 5 MB (5,000,000 bytes)</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canSubmit}
              onClick={(event) => {
                trigger.current = event.currentTarget
                void chooseLocal()
              }}
            >
              Upload from this machine
            </Button>
          </div>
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
        {!outcomeShown && checkFiles.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!currentAccount || !canStart() || busy || checking}
            onClick={() => void check(checkFiles)}
          >
            {checkError && <FailedMark />}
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
                disabled={!canSubmit || slots === 0}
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
          {recovery?.pending === 'local-choose'
            ? 'Choose a file…'
            : recovery?.pending === 'local-check'
              ? 'Checking the upload status…'
              : 'Working with the selected file…'}
        </p>
      )}
      {localResult?.message && (
        <Alert variant={localResult.upload === 'unknown' ? 'destructive' : 'default'}>
          <AlertTitle>
            {localResult.upload === 'unknown' ? 'Upload outcome is unknown' : 'Local file result'}
          </AlertTitle>
          <AlertDescription>
            <p>{localResult.message}</p>
            {localResult.upload === 'not-started' && localResult.phase === 'staged' && (
              <p>This file is selected but has not been uploaded or attached.</p>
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
            {(localResult.upload === 'unknown' || localResult.upload === 'confirmed') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!currentAccount || localBusy || !canStart()}
                onClick={() => void checkLocal()}
              >
                {localStatusError != null && <FailedMark />}
                Check upload status (read-only)
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {localResult?.attachment && (
        <AttachmentOutcome
          submission={{
            files: driveAttachments(localResult.attachment.attachments),
            result: localResult.attachment,
          }}
          accessCheck={localFreshAccessCheck}
          checkFailed={false}
          calendar={calendar}
          canCheck={currentAccount && !recovery?.pending}
          onCheck={filesToCheck.length > 0 ? () => void check(filesToCheck) : undefined}
          onOpenConnections={onOpenConnections}
        />
      )}
      {localResult?.reconnect && (
        <Button type="button" size="sm" variant="outline" onClick={onOpenConnections}>
          Open Connections
        </Button>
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
      {outcomeShown && (
        <AttachmentOutcome
          submission={submission}
          accessCheck={accessCheck}
          checkFailed={checkError !== null}
          calendar={calendar}
          canCheck={currentAccount && !recovery?.pending}
          onCheck={checkFiles.length > 0 ? () => void check(checkFiles) : undefined}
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
      )}{' '}
      <Dialog
        open={localSelection !== null && currentAccount}
        onOpenChange={(open) => {
          if (!open && localSelection) void cancelLocal()
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            ;(trigger.current?.isConnected ? trigger.current : heading.current)?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>Upload and attach this file?</DialogTitle>
            <DialogDescription>
              {localSelection && (
                <>
                  <strong>{localSelection.name}</strong> · {localSelection.size.toLocaleString()}{' '}
                  bytes will be uploaded to Drive and attached to <strong>{eventTitle}</strong>{' '}
                  using <strong>{account?.email ?? 'the connected Google account'}</strong>. Holi
                  will try to give current eligible guests private viewer access, while preserving
                  existing stronger access. No public access will be granted. Google may email
                  guests when sharing changes. Files must be no larger than 5 MB (5,000,000 bytes).
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => void cancelLocal()}>
              {localBusy ? 'Stop remaining work' : 'Cancel'}
            </Button>
            <Button
              type="button"
              disabled={
                !currentAccount ||
                localBusy ||
                (recovery?.pending !== 'local-review' && !canSubmit) ||
                !data?.canAttach
              }
              onClick={() => void submitLocal()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
            >
              Upload, attach and share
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

/**
 * Raise a failed call as an error toast whose one action is its fix: Open
 * Connections when Google needs consent, else Retry. A second failure with the
 * same text raises it again, so a retry that failed never looks like nothing.
 */
function useFailureToast(
  name: string,
  error: unknown,
  {
    fallback,
    retry,
    onOpenConnections,
  }: { fallback: string; retry: () => void; onOpenConnections: () => void },
) {
  const failed = error != null
  const message = failed ? messageOf(error, fallback) : null
  const show = useErrorToast(name, message, {
    action:
      failed && attachmentConsentNeeded(error)
        ? { label: 'Open Connections', onClick: onOpenConnections }
        : { label: 'Retry', onClick: retry },
  })
  const last = useRef({ error, message })
  useEffect(() => {
    const previous = last.current
    last.current = { error, message }
    if (failed && error !== previous.error && message === previous.message) show()
  }, [failed, error, message, show])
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
