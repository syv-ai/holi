import { useAtomValue, useStore } from 'jotai'
import { isLocalOnlyPath } from '@holi/shared'
import { createPortal } from 'react-dom'
import { PaperclipIcon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { Ref } from 'react'
import { useGoogleAccount } from './account'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { ChipInput } from './chip-input'
import { SandboxedHtml } from './sandboxed-html'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  snapshotAtom,
  cn,
  plainMarkdownExtensions,
  registerBuffer,
  useVimEditor,
  useVimField,
  VimFieldMode,
  vimCodeEditingAtom,
} from '@/plugin-api'
import { composeFrom, type ComposeIntent } from './compose-intent'
import { renderMailMarkdown } from './mail-markdown'
import { mailHtmlToMarkdown } from './mail-unmarkdown'
import { sanitizeMailHtml } from './mail-html'
import { describeSendFailure, type SendFailure } from './mail-send-failure'
import { MAY_HAVE_GONE_BODY, MAY_HAVE_GONE_TITLE } from './scheduled-send-copy'
import { SendLaterDialog } from './send-later-dialog'
import { useErrorToast } from './use-error-toast'
import type { MailAddress } from './mail-types'
import type { MailAttachment } from '../shared/types'
import { googleCap } from './google-cap'

const AUTOSAVE_IDLE_MS = 2000
const NOT_SCHEDULED = 'That was not scheduled. Your draft is still here.'

type SaveState = 'pristine' | 'dirty' | 'saving' | 'saved' | 'error'
type FailedOperation = 'load' | 'save' | 'send' | 'discard'

const SAVE_LABEL: Record<SaveState, string> = {
  pristine: '',
  dirty: 'Unsaved changes',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Not saved',
}

export interface MailComposerHandle {
  prepareToLeave(): Promise<boolean>
}

export interface MailComposerProps {
  ref?: Ref<MailComposerHandle>
  accountSub?: string
  intent: ComposeIntent
  draftId?: string
  sendAs?: string[]
  suggestions?: MailAddress[]
  contactLookup?: import('./contact-lookup').ContactLookup | null
  onSent: (draft: { id: string | null }) => void
  onScheduled?: (sendAt: number) => void
  scheduledNote?: string
  mayHaveGone?: boolean
  onDiscarded: () => void
  onClose: () => void
  onReconnect?: () => void
  bare?: boolean
  sendActionTarget?: HTMLElement | null
}

const COMPOSE_VIEWS = [
  { value: 'edit', label: 'Edit' },
  { value: 'preview', label: 'Preview' },
] as const satisfies readonly { value: 'edit' | 'preview'; label: string }[]

interface LoadedDraft {
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  markdown: string
  foreign: boolean
  threadId: string | undefined
  attachments: MailAttachment[]
}

export function MailComposer({
  intent,
  draftId,
  sendAs = [],
  suggestions = [],
  contactLookup,
  onSent,
  onScheduled,
  scheduledNote,
  mayHaveGone = false,
  onDiscarded,
  onClose,
  onReconnect,
  bare = false,
  ref,
  accountSub: accountSubProp,
  sendActionTarget,
}: MailComposerProps): React.JSX.Element {
  const store = useStore()
  const activeRemote = useAtomValue(activeRemoteAtom)
  const remoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const [originRevision] = useState(remoteRevision)
  const [remote] = useState(activeRemote)
  const vimEnabled = useAtomValue(vimCodeEditingAtom)
  const { currentSub } = useGoogleAccount()
  const accountSubRef = useRef<string | null>(accountSubProp ?? currentSub)
  if (accountSubRef.current === null && currentSub !== null) accountSubRef.current = currentSub
  const vault = useCallback((): string => {
    if (remote === null) throw new Error('No vault is open.')
    return remote
  }, [remote])
  const [threadId, setThreadId] = useState<string | undefined>(
    intent.kind === 'new' ? undefined : intent.threadId,
  )
  const forwardOf = useMemo(
    () => (intent.kind === 'forward' ? { messageId: intent.parent.id } : undefined),
    [intent],
  )
  const forwarded = intent.kind === 'forward' ? intent.parent.attachments : []

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const opening = useMemo(() => composeFrom(intent, sendAs), [])

  const [to, setTo] = useState<MailAddress[]>(opening.to)
  const [cc, setCc] = useState<MailAddress[]>(opening.cc)
  const [bcc, setBcc] = useState<MailAddress[]>([])
  const [showCc, setShowCc] = useState(opening.cc.length > 0)
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(opening.subject)
  const [markdown, setMarkdown] = useState(opening.body)
  const [attachments, setAttachments] = useState<MailAttachment[]>([])
  const attachmentsEditedRef = useRef(false)
  const [selectingAttachments, setSelectingAttachments] = useState(false)
  const [loadingForwardAttachments, setLoadingForwardAttachments] = useState(false)
  const [forwardLoadAttempt, setForwardLoadAttempt] = useState(0)
  const [forwardLoadFailed, setForwardLoadFailed] = useState(false)
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false)
  const [vaultPickerOpen, setVaultPickerOpen] = useState(false)
  const snapshot = useAtomValue(snapshotAtom)
  const contextRef = useRef({ remote: activeRemote, accountSub: currentSub })
  if (contextRef.current.remote !== activeRemote || contextRef.current.accountSub !== currentSub)
    contextRef.current = { remote: activeRemote, accountSub: currentSub }
  const attachmentContextCurrent = (): boolean =>
    store.get(activeRemoteAtom) === remote &&
    store.get(activeRemoteRevisionValueAtom) === originRevision &&
    contextRef.current.remote === remote &&
    contextRef.current.accountSub === accountSubRef.current
  const selectingAttachmentsRef = useRef(false)
  const selectionBarrierRef = useRef<Promise<void> | null>(null)
  const [loads, setLoads] = useState(0)
  const [tab, setTab] = useState<'edit' | 'preview'>('edit')
  const [foreign, setForeign] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('pristine')
  const [failure, setFailure] = useState<SendFailure | null>(null)
  const [failedOperation, setFailedOperation] = useState<FailedOperation | null>(null)
  const [sending, setSending] = useState(false)
  const [departing, setDeparting] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [confirmingSubject, setConfirmingSubject] = useState(false)
  const [confirmingRepeat, setConfirmingRepeat] = useState(false)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)

  const draftRef = useRef<string | null>(draftId ?? null)
  const savingRef = useRef(false)
  const queuedRef = useRef(false)
  const dirtyRef = useRef(false)
  const mountedRef = useRef(true)

  const latest = useRef({ to, cc, bcc, subject, markdown, attachments })
  latest.current = { to, cc, bcc, subject, markdown, attachments }
  const editVersion = useRef(0)
  const loadingRef = useRef(draftId !== undefined)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const sectionRef = useRef<HTMLElement | null>(null)
  const originRef = useRef<HTMLElement | null>(
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null),
  )
  const focusLoadedDraftRef = useRef(false)

  useLayoutEffect(() => {
    const section = sectionRef.current
    const origin = originRef.current
    if (intent.kind !== 'new') section?.scrollIntoView({ block: 'start' })
    if (draftId === undefined && intent.kind === 'new') {
      section?.querySelector<HTMLElement>('[aria-label="To"]')?.focus()
    }
    return () => {
      if (section?.contains(document.activeElement) && origin !== null && origin.isConnected) {
        origin.focus()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useLayoutEffect(() => {
    if (loads === 0 || !focusLoadedDraftRef.current) return
    focusLoadedDraftRef.current = false
    sectionRef.current?.querySelector<HTMLElement>('[aria-label="To"]')?.focus()
  }, [loads])

  const applyLoaded = (draft: LoadedDraft): void => {
    latest.current = {
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc ?? [],
      subject: draft.subject,
      markdown: draft.markdown,
      attachments: draft.attachments,
    }
    setTo(draft.to)
    const loadedBcc = draft.bcc ?? []
    setCc(draft.cc)
    setBcc(loadedBcc)
    setShowCc(draft.cc.length > 0)
    setShowBcc(loadedBcc.length > 0)
    setSubject(draft.subject)
    setMarkdown(draft.markdown)
    setAttachments(draft.attachments)
    attachmentsEditedRef.current = false
    setLoads((n) => n + 1)
    setForeign(draft.foreign)
    if (draft.threadId !== undefined) setThreadId(draft.threadId)
    dirtyRef.current = false
    setSaveState('pristine')
  }

  useEffect(() => {
    if (draftId === undefined) return
    let cancelled = false
    if (remote === null || accountSubRef.current === null) return
    void googleCap
      .draftBody(remote, { id: draftId, expectedAccountSub: accountSubRef.current ?? undefined })
      .then((draft) => {
        if (cancelled || editVersion.current !== 0 || !mountedRef.current) return
        loadingRef.current = false
        focusLoadedDraftRef.current = document.activeElement === originRef.current
        const body =
          draft.markdown ?? (draft.html === null ? draft.text : mailHtmlToMarkdown(draft.html))
        applyLoaded({
          to: draft.to,
          cc: draft.cc,
          bcc: draft.bcc,
          subject: draft.subject,
          markdown: body,
          foreign: draft.foreign,
          threadId: draft.threadId ?? undefined,
          attachments: draft.attachments ?? [],
        })
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          loadingRef.current = true
          setFailedOperation('load')
          setFailure(describeSendFailure(error))
        }
      })
    return () => {
      cancelled = true
    }
  }, [draftId, remote, currentSub, loadAttempt])

  useEffect(() => {
    if (
      intent.kind !== 'forward' ||
      draftId !== undefined ||
      remote === null ||
      accountSubRef.current === null
    )
      return
    let cancelled = false
    setLoadingForwardAttachments(true)
    void googleCap
      .forwardAttachments(remote, {
        messageId: intent.parent.id,
        expectedAccountSub: accountSubRef.current,
      })
      .then((parts) => {
        if (cancelled || !mountedRef.current) return
        latest.current = { ...latest.current, attachments: parts }
        setAttachments(parts)
        setForwardLoadFailed(false)
        setAttachmentError(null)
      })
      .catch((error: unknown) => {
        if (!cancelled && mountedRef.current) {
          setForwardLoadFailed(true)
          setAttachmentError(
            error instanceof Error ? error.message : 'Attachments could not be loaded.',
          )
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoadingForwardAttachments(false)
      })
    return () => {
      cancelled = true
    }
  }, [intent, draftId, remote, forwardLoadAttempt])

  const html = useMemo(
    () => (tab === 'preview' ? renderMailMarkdown(markdown) : ''),
    [tab, markdown],
  )

  const payload = useCallback(() => {
    const current = latest.current
    const rendered = renderMailMarkdown(current.markdown)
    return {
      to: current.to.map((address) => address.email),
      ...(current.cc.length === 0 ? {} : { cc: current.cc.map((address) => address.email) }),
      ...(current.bcc.length === 0 ? {} : { bcc: current.bcc.map((address) => address.email) }),
      subject: current.subject,
      body: current.markdown,
      html: sanitizeMailHtml(rendered, { allowRemoteContent: true }).html,
      ...(attachmentsEditedRef.current ? { attachments: current.attachments } : {}),
    }
  }, [])

  const runSave = useCallback(async (): Promise<void> => {
    savingRef.current = true
    if (mountedRef.current) setSaveState('saving')
    let saveError: unknown
    try {
      if (accountSubRef.current === null)
        throw new Error('No Google account is connected to this vault.')
      const result = await googleCap.saveDraft(vault(), {
        expectedAccountSub: accountSubRef.current ?? undefined,
        ...(draftRef.current === null ? {} : { draftId: draftRef.current }),
        ...(threadId === undefined ? {} : { threadId }),
        ...(forwardOf === undefined ? {} : { forwardOf }),
        mail: payload(),
      })
      if (result.id !== null) draftRef.current = result.id
      if (draftRef.current === null)
        throw new Error('Draft could not be saved; Gmail returned no draft id.')
      if (!queuedRef.current) dirtyRef.current = false
      if (mountedRef.current) {
        setSaveState(queuedRef.current ? 'dirty' : 'saved')
        setFailure(null)
        setFailedOperation(null)
      }
    } catch (error) {
      dirtyRef.current = true
      if (mountedRef.current) {
        setSaveState('error')
        setFailedOperation('save')
        setFailure({
          message: error instanceof Error ? error.message : 'Draft could not be saved.',
          action: 'retry',
        })
      }
      saveError = error
    } finally {
      savingRef.current = false
    }
    if (queuedRef.current) {
      queuedRef.current = false
      await runSave()
      saveError = undefined
    }
    if (saveError !== undefined) throw saveError
  }, [payload, threadId, forwardOf, vault])

  const inFlightRef = useRef<Promise<void> | null>(null)

  const save = useCallback(async (): Promise<void> => {
    if (selectionBarrierRef.current !== null) await selectionBarrierRef.current
    if (savingRef.current) {
      await inFlightRef.current
      return
    }
    if (!dirtyRef.current) return
    const chain = runSave()
    inFlightRef.current = chain
    try {
      await chain
    } finally {
      if (inFlightRef.current === chain) inFlightRef.current = null
    }
  }, [runSave])

  const markDirty = useCallback(
    (patch?: Partial<typeof latest.current>, allowDeparture = false): boolean => {
      if (
        loadingRef.current ||
        sendingRef.current ||
        (departingRef.current && !allowDeparture) ||
        discardingRef.current
      )
        return false
      if (patch !== undefined) latest.current = { ...latest.current, ...patch }
      editVersion.current += 1
      dirtyRef.current = true
      if (savingRef.current) queuedRef.current = true
      setSaveState((state) => (state === 'saving' ? state : 'dirty'))
      return true
    },
    [],
  )

  useEffect(() => {
    if (!dirtyRef.current) return
    const timer = setTimeout(() => void save().catch(() => {}), AUTOSAVE_IDLE_MS)
    return () => clearTimeout(timer)
  }, [to, cc, bcc, subject, markdown, attachments, save])

  useEffect(
    () =>
      registerBuffer(
        () => save(),
        () => save(),
        (frozen) => {
          departingRef.current = frozen
          setDeparting(frozen)
        },
        {
          remote,
          path: `Mail draft ${draftId ?? 'new message'}`,
          tab: 'holi:app:mail',
        },
      ),
    [save, remote, draftId],
  )

  const saveOnUnmount = useRef(save)
  saveOnUnmount.current = save
  useEffect(() => {
    return () => {
      mountedRef.current = false
      if (dirtyRef.current) void saveOnUnmount.current().catch(() => {})
    }
  }, [])

  const sendingRef = useRef(false)
  const departingRef = useRef(false)
  const discardingRef = useRef(false)
  const canSend =
    to.length > 0 &&
    !forwardLoadFailed &&
    !sending &&
    !departing &&
    !discarding &&
    !loadingRef.current &&
    !loadingForwardAttachments &&
    !selectingAttachments
  const fieldIdentity = `${accountSubProp ?? currentSub ?? 'no-account'}:${draftId ?? 'new'}:${loads}:${tab}:${confirmingSubject}:${confirmingDiscard}`
  const subjectVim = useVimField(`google-subject:${fieldIdentity}`, subject)

  const send = useCallback(
    async (toldItMayHaveGone = false): Promise<void> => {
      if (
        sendingRef.current ||
        discardingRef.current ||
        departingRef.current ||
        loadingRef.current ||
        selectingAttachmentsRef.current
      )
        return
      sendingRef.current = true
      setSending(true)
      setFailure(null)
      setFailedOperation(null)
      try {
        if (dirtyRef.current) {
          try {
            await save()
          } catch {
            return
          }
        }
        if (accountSubRef.current === null)
          throw new Error('No Google account is connected to this vault.')
        const result = await googleCap.send(vault(), {
          expectedAccountSub: accountSubRef.current ?? undefined,
          ...(draftRef.current === null ? {} : { draftId: draftRef.current }),
          ...(threadId === undefined ? {} : { threadId }),
          ...(forwardOf === undefined ? {} : { forwardOf }),
          ...(toldItMayHaveGone ? { mayHaveGone: true } : {}),
          mail: payload(),
        })
        if (mountedRef.current) onSent(result)
      } catch (error: unknown) {
        if (mountedRef.current) {
          setFailedOperation('send')
          const sendFailure = describeSendFailure(error)
          setFailure({
            ...sendFailure,
            action: sendFailure.action === null ? 'retry' : sendFailure.action,
          })
        }
      } finally {
        sendingRef.current = false
        if (mountedRef.current) setSending(false)
      }
    },
    [onSent, payload, save, threadId, forwardOf, vault],
  )

  const [choosingTime, setChoosingTime] = useState(false)
  const sendLater = useCallback(
    async (sendAt: number): Promise<string | null> => {
      if (
        sendingRef.current ||
        discardingRef.current ||
        departingRef.current ||
        loadingRef.current ||
        selectingAttachmentsRef.current
      )
        return NOT_SCHEDULED
      sendingRef.current = true
      setSending(true)
      setFailure(null)
      setFailedOperation(null)
      try {
        if (draftRef.current === null) dirtyRef.current = true
        if (dirtyRef.current) {
          try {
            await save()
          } catch {
            return 'Your draft could not be saved, so nothing was scheduled.'
          }
        }
        if (accountSubRef.current === null || draftRef.current === null)
          throw new Error('No Google account is connected to this vault.')
        await googleCap.scheduleSend(vault(), {
          expectedAccountSub: accountSubRef.current,
          draftId: draftRef.current,
          sendAt,
        })
        if (mountedRef.current) onScheduled?.(sendAt)
        return null
      } catch (error: unknown) {
        const described = describeSendFailure(error)
        const message =
          error instanceof Error && error.message !== '' ? described.message : NOT_SCHEDULED
        if (mountedRef.current && described.action === 'reconnect')
          setFailure({ message, action: 'reconnect' })
        return message
      } finally {
        sendingRef.current = false
        if (mountedRef.current) setSending(false)
      }
    },
    [onScheduled, save, vault],
  )

  const [confirmingFor, setConfirmingFor] = useState<'send' | 'later'>('send')
  const attemptSend = (): void => {
    if (subject.trim() === '' && !(confirmingSubject && confirmingFor === 'send')) {
      setConfirmingFor('send')
      setConfirmingSubject(true)
      return
    }
    setConfirmingSubject(false)
    if (mayHaveGone) setConfirmingRepeat(true)
    else void send()
  }
  const attemptSendLater = (): void => {
    if (subject.trim() === '' && !(confirmingSubject && confirmingFor === 'later')) {
      setConfirmingFor('later')
      setConfirmingSubject(true)
      return
    }
    setConfirmingSubject(false)
    setChoosingTime(true)
  }
  const confirmSubject = confirmingFor === 'later' ? attemptSendLater : attemptSend
  const confirmSubjectLabel = confirmingFor === 'later' ? 'Continue' : 'Send anyway'

  const discard = async (): Promise<void> => {
    if (
      discardingRef.current ||
      sendingRef.current ||
      departingRef.current ||
      selectingAttachmentsRef.current
    )
      return
    discardingRef.current = true
    setDiscarding(true)
    if (inFlightRef.current !== null) {
      try {
        await inFlightRef.current
      } catch {}
    }
    if (draftRef.current !== null) {
      try {
        await googleCap.discardDraft(vault(), {
          draftId: draftRef.current,
          expectedAccountSub:
            accountSubRef.current ??
            (() => {
              throw new Error('No Google account is connected to this vault.')
            })(),
          ...(threadId === undefined ? {} : { threadId }),
        })
      } catch (error: unknown) {
        if (mountedRef.current) {
          setFailedOperation('discard')
          const discardFailure = describeSendFailure(error)
          setFailure({
            ...discardFailure,
            action: discardFailure.action === null ? 'retry' : discardFailure.action,
          })
        }
        discardingRef.current = false
        if (mountedRef.current) setDiscarding(false)
        return
      }
    }
    dirtyRef.current = false
    setFailedOperation(null)
    if (mountedRef.current) onDiscarded()
  }

  const prepareToLeave = useCallback(async (): Promise<boolean> => {
    if (!mountedRef.current || sendingRef.current || discardingRef.current || departingRef.current)
      return false
    if (selectionBarrierRef.current !== null) await selectionBarrierRef.current
    if (!dirtyRef.current) return true
    departingRef.current = true
    setDeparting(true)
    try {
      await save()
      return true
    } catch {
      return false
    } finally {
      departingRef.current = false
      if (mountedRef.current) setDeparting(false)
    }
  }, [save])
  useImperativeHandle(ref, () => ({ prepareToLeave }), [prepareToLeave])

  const attemptClose = async (): Promise<void> => {
    if (!(await prepareToLeave()) || !mountedRef.current) return
    onClose()
  }

  const retryFailed = () => {
    setFailure(null)
    switch (failedOperation) {
      case 'load':
        loadingRef.current = true
        setLoadAttempt((n) => n + 1)
        break
      case 'save':
        void save().catch(() => {})
        break
      case 'send':
        void send()
        break
      case 'discard':
        void discard()
        break
      case null:
        break
    }
  }
  useErrorToast('mail-composer', failure?.message ?? null, {
    action:
      failure?.action === 'retry'
        ? { label: 'Retry', onClick: retryFailed }
        : failure?.action === 'reconnect' && onReconnect !== undefined
          ? { label: 'Reconnect', onClick: onReconnect }
          : undefined,
  })

  const selectAttachments = async (paths?: string[]): Promise<void> => {
    if (
      selectingAttachmentsRef.current ||
      accountSubRef.current === null ||
      !attachmentContextCurrent()
    )
      return
    let releaseSelection!: () => void
    const selectionBarrier = new Promise<void>((resolve) => {
      releaseSelection = resolve
    })
    selectionBarrierRef.current = selectionBarrier
    selectingAttachmentsRef.current = true
    setSelectingAttachments(true)
    const ownerVersion = editVersion.current
    const ownerContext = contextRef.current
    try {
      const params = { expectedAccountSub: accountSubRef.current }
      const selected =
        paths === undefined
          ? await googleCap.chooseMailAttachments(vault(), params)
          : await googleCap.attachVaultMailFiles(vault(), { ...params, paths })
      if (
        selected === null ||
        selected.length === 0 ||
        contextRef.current !== ownerContext ||
        !attachmentContextCurrent() ||
        !mountedRef.current ||
        discardingRef.current ||
        sendingRef.current
      )
        return
      const next = [...latest.current.attachments, ...selected]
      setAttachmentError(null)
      if (markDirty({ attachments: next }, true)) {
        setAttachments(next)
        attachmentsEditedRef.current = true
      }
    } catch (error) {
      if (
        mountedRef.current &&
        contextRef.current === ownerContext &&
        attachmentContextCurrent() &&
        editVersion.current === ownerVersion
      )
        setAttachmentError(error instanceof Error ? error.message : 'Files could not be attached.')
    } finally {
      selectingAttachmentsRef.current = false
      if (selectionBarrierRef.current === selectionBarrier) selectionBarrierRef.current = null
      releaseSelection()
      if (mountedRef.current) setSelectingAttachments(false)
    }
  }

  return (
    <section
      ref={sectionRef}
      className={cn('flex min-h-0 flex-col gap-2', !bare && 'border-t border-divider py-3')}
      aria-label="Compose mail"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation()
          attemptClose()
        }
      }}
    >
      {bare && (
        <div className="flex items-center justify-between gap-2 border-b border-divider pb-2">
          <h2 className="text-sm font-medium">{draftId === undefined ? 'New message' : 'Draft'}</h2>
          <Button type="button" size="sm" variant="ghost" onClick={attemptClose}>
            Close
          </Button>
        </div>
      )}
      {loadingRef.current && draftId !== undefined && (
        <div role="status" aria-label="Loading draft" className="flex flex-col gap-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-40 w-full" />
        </div>
      )}

      {scheduledNote !== undefined && (
        <p className="rounded-md bg-muted px-2 py-1 type-caption" aria-live="polite">
          {saveState === 'pristine'
            ? scheduledNote
            : 'The previously saved draft remains scheduled until this edit is saved. If saving fails, the scheduled draft may still send.'}
        </p>
      )}

      {foreign && (
        <p className="rounded-md bg-muted px-2 py-1 type-caption" data-testid="foreign-notice">
          This draft was written outside Holi and has been converted to markdown. Saving will
          replace the original formatting.
        </p>
      )}

      <div className="flex items-baseline gap-2">
        <span className="w-12 shrink-0 type-caption">To</span>
        <ChipInput
          label="To"
          disabled={loadingRef.current || sending || departing || discarding}
          value={to}
          onChange={(next) => {
            if (markDirty({ to: next })) setTo(next)
          }}
          suggestions={suggestions}
          lookup={contactLookup}
          vimIdentity={`google-to:${fieldIdentity}`}
        />
        {!showCc && (
          <Button
            variant="ghost"
            size="sm"
            disabled={sending || departing || discarding}
            onClick={() => setShowCc(true)}
          >
            Cc
          </Button>
        )}
        {!showBcc && (
          <Button
            variant="ghost"
            size="sm"
            disabled={loadingRef.current || sending || departing || discarding}
            onClick={() => setShowBcc(true)}
          >
            Bcc
          </Button>
        )}
      </div>

      {showCc && (
        <div className="flex items-baseline gap-2">
          <span className="w-12 shrink-0 type-caption">Cc</span>
          <ChipInput
            label="Cc"
            disabled={loadingRef.current || sending || departing || discarding}
            value={cc}
            onChange={(next) => {
              if (markDirty({ cc: next })) setCc(next)
            }}
            suggestions={suggestions}
            lookup={contactLookup}
            vimIdentity={`google-cc:${fieldIdentity}`}
          />
        </div>
      )}

      {showBcc && (
        <div className="flex items-baseline gap-2">
          <span className="w-12 shrink-0 type-caption">Bcc</span>
          <ChipInput
            label="Bcc"
            disabled={loadingRef.current || sending || departing || discarding}
            value={bcc}
            onChange={(next) => {
              if (markDirty({ bcc: next })) setBcc(next)
            }}
            suggestions={suggestions}
            lookup={contactLookup}
            vimIdentity={`google-bcc:${fieldIdentity}`}
          />
        </div>
      )}

      <div className="flex items-baseline gap-2">
        <span className="w-12 shrink-0 type-caption">Subject</span>
        <Input
          aria-label="Subject"
          disabled={loadingRef.current || sending || departing || discarding}
          value={subject}
          {...subjectVim.vimFieldProps}
          onChange={(event) => {
            if (markDirty({ subject: event.target.value })) setSubject(event.target.value)
          }}
          onBlur={(event) => {
            subjectVim.vimFieldProps.onBlur?.(event)
            void save().catch(() => {})
          }}
        />
        <VimFieldMode mode={subjectVim.vimFieldMode} />
      </div>

      {forwarded.length > 0 && attachments.length === 0 && (
        <p className="type-caption" data-testid="forwarded-attachments">
          Attached: {forwarded.map((file) => file.filename).join(', ')}
        </p>
      )}

      {attachmentError !== null && (
        <div className="flex items-center gap-2" role="status">
          <span>{attachmentError}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              forwardLoadFailed
                ? setForwardLoadAttempt((attempt) => attempt + 1)
                : setAttachmentMenuOpen(true)
            }
          >
            Retry
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2" aria-label="Attachments">
        {attachments.map((file, index) => (
          <div key={`${file.filename}:${index}`} className="flex items-center gap-2 type-caption">
            <span>
              {file.filename} ({((file.data.length * 3) / 4 / 1024).toFixed(0)} KB)
            </span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={`Remove ${file.filename}`}
              disabled={selectingAttachments || sending || departing || discarding}
              onClick={() => {
                const next = attachments.filter((_, position) => position !== index)
                if (markDirty({ attachments: next })) {
                  setAttachments(next)
                  attachmentsEditedRef.current = true
                }
              }}
            >
              ×
            </Button>
          </div>
        ))}
        <Tooltip>
          <DropdownMenu open={attachmentMenuOpen} onOpenChange={setAttachmentMenuOpen}>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Attach files"
                  aria-busy={loadingForwardAttachments || selectingAttachments}
                  disabled={
                    loadingRef.current ||
                    selectingAttachments ||
                    loadingForwardAttachments ||
                    forwardLoadFailed ||
                    sending ||
                    departing ||
                    discarding
                  }
                >
                  <PaperclipIcon aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => setVaultPickerOpen(true)}>
                From vault
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={async () => {
                  await selectAttachments()
                }}
              >
                From computer
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <TooltipContent>Attach files</TooltipContent>
        </Tooltip>
        <CommandDialog
          open={vaultPickerOpen}
          onOpenChange={setVaultPickerOpen}
          title="Choose vault files"
          description="Search files in this vault to attach."
        >
          <Command>
            <CommandInput placeholder="Search vault files" />
            <CommandList>
              <CommandEmpty>No files found.</CommandEmpty>
              {(attachmentContextCurrent()
                ? [
                    ...snapshot.docs,
                    ...snapshot.files,
                    ...Object.values(snapshot.claimed).flatMap(({ items, broken }) => [
                      ...items,
                      ...broken,
                    ]),
                  ]
                : []
              )
                .filter((file) => !isLocalOnlyPath(file.path))
                .map((file) => (
                  <CommandItem
                    key={file.path}
                    value={file.path}
                    onSelect={() => {
                      setVaultPickerOpen(false)
                      void selectAttachments([file.path])
                    }}
                  >
                    {file.path}
                  </CommandItem>
                ))}
            </CommandList>
          </Command>
        </CommandDialog>
        {(loadingForwardAttachments || selectingAttachments) && (
          <span role="status" className="type-caption">
            {loadingForwardAttachments ? 'Loading attachments…' : 'Reading files…'}
          </span>
        )}
      </div>

      <ToggleGroup
        type="single"
        aria-label="Compose view"
        size="sm"
        spacing={1}
        disabled={sending || departing || discarding}
        value={tab}
        onValueChange={(which) => {
          if (which !== 'edit' && which !== 'preview') return
          if (which === 'preview' && tab !== 'preview') void save().catch(() => {})
          setTab(which)
        }}
      >
        {COMPOSE_VIEWS.map((view) => (
          <ToggleGroupItem key={view.value} value={view.value}>
            {view.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {tab === 'edit' ? (
        <MarkdownEditor
          key={loads}
          focusOnMount={draftId === undefined && intent.kind !== 'new'}
          disabled={loadingRef.current || sending || departing || discarding}
          vimEnabled={vimEnabled}
          value={markdown}
          onChange={(next) => {
            if (markDirty({ markdown: next })) setMarkdown(next)
          }}
          onBlur={() => void save().catch(() => {})}
        />
      ) : (
        <SandboxedHtml
          html={html}
          label="Preview of your message"
          hintScope={`composer:${accountSubRef.current ?? 'no-account'}:active-account:${currentSub ?? 'none'}:draft:${draftRef.current ?? draftId ?? 'new'}:${loads}:${tab}`}
          mailHints
        />
      )}

      {confirmingSubject && sendActionTarget == null && (
        <div className="flex items-center gap-2 text-xs" role="alert">
          <span className="min-w-0 flex-1">Send without a subject?</span>
          <Button size="sm" disabled={sending || departing || discarding} onClick={confirmSubject}>
            {confirmSubjectLabel}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={sending || departing || discarding}
            onClick={() => setConfirmingSubject(false)}
          >
            Go back
          </Button>
        </div>
      )}

      {confirmingDiscard && (
        <div className="flex items-center gap-2 text-xs" role="alert">
          <span className="min-w-0 flex-1">Discard this draft?</span>
          <Button
            size="sm"
            variant="destructive"
            disabled={sending || departing || discarding}
            onClick={() => void discard()}
          >
            Discard draft
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={sending || departing || discarding}
            onClick={() => {
              setConfirmingDiscard(false)
              void save().catch(() => {})
            }}
          >
            Keep
          </Button>
        </div>
      )}

      <div className="flex items-center gap-2">
        {sendActionTarget == null && (
          <Button size="sm" disabled={!canSend} onClick={attemptSend}>
            Send
          </Button>
        )}
        {onScheduled !== undefined && (
          <Button size="sm" variant="outline" disabled={!canSend} onClick={attemptSendLater}>
            Send later
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={
            sending || departing || discarding || selectingAttachments || loadingForwardAttachments
          }
          onClick={() => {
            if (
              sendingRef.current ||
              departingRef.current ||
              discardingRef.current ||
              selectingAttachments ||
              loadingForwardAttachments
            )
              return
            if (draftRef.current === null && !dirtyRef.current) {
              if (mountedRef.current) onDiscarded()
            } else setConfirmingDiscard(true)
          }}
        >
          Discard
        </Button>
        {to.length === 0 && <span className="type-caption">Add a recipient</span>}
        <span className="ml-auto type-caption" data-testid="save-state" aria-live="polite">
          {SAVE_LABEL[saveState]}
        </span>
      </div>
      {sendActionTarget != null &&
        createPortal(
          <Button size="sm" disabled={!canSend} onClick={attemptSend}>
            Send
          </Button>,
          sendActionTarget,
        )}
      {onScheduled !== undefined && (
        <SendLaterDialog
          open={choosingTime}
          onOpenChange={setChoosingTime}
          title="Send later"
          confirmLabel="Schedule"
          onSchedule={sendLater}
        />
      )}
      <ConfirmDialog
        open={confirmingRepeat}
        onOpenChange={setConfirmingRepeat}
        title={MAY_HAVE_GONE_TITLE}
        description={MAY_HAVE_GONE_BODY}
        confirmLabel="Send now"
        cancelLabel="Go back"
        onConfirm={() => {
          setConfirmingRepeat(false)
          void send(true)
        }}
      />
      {sendActionTarget != null && (
        <ConfirmDialog
          open={confirmingSubject}
          onOpenChange={setConfirmingSubject}
          title="Send without a subject?"
          confirmLabel={confirmSubjectLabel}
          cancelLabel="Go back"
          onConfirm={confirmSubject}
        />
      )}
    </section>
  )
}

function MarkdownEditor({
  value,
  onChange,
  onBlur,
  disabled,
  vimEnabled,
  focusOnMount = false,
}: {
  disabled: boolean
  focusOnMount?: boolean
  vimEnabled: boolean
  value: string
  onChange: (next: string) => void
  onBlur: () => void
}): React.JSX.Element {
  const host = useRef<HTMLDivElement | null>(null)
  const notify = useRef(onChange)
  notify.current = onChange
  const blurred = useRef(onBlur)
  blurred.current = onBlur
  const initial = useRef(value)
  const editable = useRef(new Compartment())
  const viewRef = useRef<EditorView | null>(null)
  const ignoreOpeningBlur = useRef(focusOnMount)
  const interactiveVim = useRef(vimEnabled && !disabled)
  interactiveVim.current = vimEnabled && !disabled
  const modeRef = useRef('')
  const [mode, setMode] = useState('')
  const [view, setView] = useState<EditorView | null>(null)
  const [focused, setFocused] = useState(false)
  const vim = useVimEditor(
    view,
    vimEnabled && !disabled,
    focused && !disabled,
    (nextMode) => {
      modeRef.current = nextMode
      setMode(nextMode)
    },
    () => {},
  )

  useEffect(() => {
    const parent = host.current
    if (parent === null) return
    const view = new EditorView({
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          ...plainMarkdownExtensions(),
          vim.extension,
          editable.current.of([
            EditorState.readOnly.of(disabled),
            EditorView.editable.of(!disabled),
          ]),
          EditorView.contentAttributes.of({ 'aria-label': 'Message', 'aria-multiline': 'true' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) notify.current(update.state.doc.toString())
            if (update.focusChanged) {
              setFocused(update.view.hasFocus)
              if (update.view.hasFocus && interactiveVim.current) {
                setMode(modeRef.current || 'normal')
              }
              if (!update.view.hasFocus) {
                setMode('')
                if (ignoreOpeningBlur.current) ignoreOpeningBlur.current = false
                else blurred.current()
              }
            }
          }),
        ],
      }),
      parent,
    })
    viewRef.current = view
    setView(view)
    if (focusOnMount) view.focus()
    return () => {
      viewRef.current = null
      view.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const editor = viewRef.current
    if (editor === null) return
    editor.dispatch({
      effects: editable.current.reconfigure([
        EditorState.readOnly.of(disabled),
        EditorView.editable.of(!disabled),
      ]),
    })
  }, [disabled])

  return (
    <div
      className="flex min-h-40 flex-1 flex-col"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false)
          setMode('')
        }
      }}
      onKeyDownCapture={vim.onKeyDownCapture}
      onKeyDown={(event) => {
        vim.onKeyDown?.(event)
        if (vimEnabled && focused && event.key === 'Escape' && modeRef.current !== 'normal') {
          event.stopPropagation()
        }
      }}
    >
      {vimEnabled && (
        <div className="min-h-6" data-testid="vim-mode-slot">
          {!disabled && focused && mode !== '' && (
            <span
              className="block px-2 py-1 type-caption"
              aria-live="polite"
              data-testid="vim-mode"
            >
              {mode.toUpperCase()}
            </span>
          )}
        </div>
      )}
      <div ref={host} className="min-h-40 flex-1 overflow-auto" data-testid="mail-body" />
    </div>
  )
}
