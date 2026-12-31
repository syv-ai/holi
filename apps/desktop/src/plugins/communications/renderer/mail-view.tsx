import { Forward, X, Archive, Trash2, Star, ListTodo, Reply, SquarePen } from 'lucide-react'
import { IconButton } from '@/composites/icon-button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from '@/components/ui/dialog'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHasCapability } from '@/plugin-api'
import type { MailDraft, MailMessage, MailThread, ProviderOperationError } from '@holi/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  contactSuggestions,
  createTask as createMailTask,
  execute,
  type ServiceProps,
  ProviderExecutionError,
} from './service-cap'
import { RecoveryNotice } from './recovery-notice'
import { useForegroundRefresh } from './foreground-refresh'

type DraftInput = Omit<MailDraft, 'vault' | 'provider' | 'account' | 'id'>
type MailViewProps = ServiceProps<'mail'> & { onDirtyChange?: (dirty: boolean) => void }

export function MailView(props: MailViewProps) {
  const { service, remote, onDirtyChange } = props
  const composeService = useRef(service)
  const mounted = useRef(true)
  const has = (operation: string) => operations.has(operation)
  const [folder, setFolder] = useState<string>()
  const [files, setFiles] = useState<MailMessage['attachments']>([])
  const [reply, setReply] = useState<{ threadId: string; messageId?: string }>()
  const listRequest = useRef(0)
  const suggestionsRequest = useRef(0)
  const suggestionsController = useRef<AbortController | null>(null)
  const [threads, setThreads] = useState<MailThread[]>([])
  const [initialLoadComplete, setInitialLoadComplete] = useState(false)
  const [folders, setFolders] = useState<{ id: string; name: string; role?: string }[]>([])
  const [selected, setSelected] = useState<MailThread | null>(null)
  const [messages, setMessages] = useState<MailMessage[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [providerError, setProviderError] = useState<ProviderOperationError | null>(null)
  const [uncertainSends, setUncertainSends] = useState<Record<string, ProviderOperationError>>({})
  const [contactsError, setContactsError] = useState<ProviderOperationError | null>(null)
  const [compose, setCompose] = useState(false)
  const [to, setTo] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [suggestions, setSuggestions] = useState<import('@holi/shared').ResourceContactAddress[]>(
    [],
  )
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const messageRequest = useRef(0)
  const loadedThreadIds = useRef(new Set<string>())
  const operations = useMemo(() => new Set<string>(service.operations), [service])
  const canCreateTask = useHasCapability('tasks.create')
  const composeDraft = (): DraftInput => ({
    to: to
      .split(',')
      .map((address) => ({ address: address.trim() }))
      .filter((address) => address.address),
    cc: [],
    bcc: [],
    subject,
    bodyText: body,
    attachments: files.map(({ id, parentId }) => ({ id, parentId })),
    threadId: reply?.threadId,
    replyToMessageId: reply?.messageId,
  })
  const reportFailure = (reason: unknown, fallback: string) => {
    if (reason instanceof ProviderExecutionError) {
      setProviderError(reason.error)
      setError(null)
    } else setError(reason instanceof Error ? reason.message : fallback)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      onDirtyChange?.(false)
    }
  }, [onDirtyChange])

  useEffect(() => {
    onDirtyChange?.(compose)
  }, [compose, onDirtyChange])

  useEffect(() => {
    if (!operations.has('folders')) return
    let active = true
    void execute(remote, service, 'folders', {})
      .then((items) => {
        if (active) setFolders(items)
      })
      .catch(() => {
        if (active) setFolders([])
      })
    return () => {
      active = false
    }
  }, [operations, remote, service])

  const folderId = folder ?? folders.find((item) => item.role === 'inbox')?.id ?? folders[0]?.id
  const load = useCallback(
    async (after?: string, signal?: AbortSignal) => {
      if (!operations.has('threads')) return
      const request = ++listRequest.current
      try {
        setError(null)
        setProviderError(null)
        const page = await execute(remote, service, 'threads', {
          folderId,
          query: query || undefined,
          cursor: after,
          limit: 30,
        })
        if (signal?.aborted || request !== listRequest.current) return
        const ids = after ? new Set(loadedThreadIds.current) : new Set<string>()
        if (service.provider === 'proton') {
          for (const item of page.items) {
            if (ids.has(item.id))
              throw new Error('The Proton inbox changed while loading more. Refresh to try again.')
            ids.add(item.id)
          }
        }
        loadedThreadIds.current = ids
        setThreads((current) => (after ? [...current, ...page.items] : page.items))
        setNextCursor(page.nextCursor)
      } catch (reason) {
        if (request !== listRequest.current) return
        if (signal?.aborted)
          return reason instanceof ProviderExecutionError ? reason.error.retryAfterMs : undefined
        if (reason instanceof ProviderExecutionError) {
          setProviderError(reason.error)
          setError(null)
          return reason.error.retryAfterMs ?? null
        }
        setError(reason instanceof Error ? reason.message : 'Could not load mail.')
        return null
      }
    },
    [folderId, operations, query, remote, service],
  )
  const recordRefresh = useForegroundRefresh(
    service.provider === 'proton' && props.visible !== false && operations.has('threads'),
    async (signal) => {
      const next = listRequest.current + 1
      const selection = messageRequest.current
      const retry = await load(undefined, signal)
      if (retry !== undefined || signal.aborted || listRequest.current !== next || !mounted.current)
        return retry
      if (selection !== messageRequest.current) return
      if (!selected || !operations.has('messages')) return
      const current = ++messageRequest.current
      try {
        const items = await execute(remote, service, 'messages', { threadId: selected.id })
        if (signal.aborted || current !== messageRequest.current || !mounted.current) return
        setSelected(items.length ? { ...selected, subject: items[0]!.subject } : null)
        setMessages(items)
      } catch (reason) {
        if (current !== messageRequest.current || !mounted.current) return
        if (signal.aborted)
          return reason instanceof ProviderExecutionError ? reason.error.retryAfterMs : undefined
        if (reason instanceof ProviderExecutionError && reason.error.code === 'not-found') {
          setSelected(null)
          setMessages([])
          return
        }
        reportFailure(reason, 'Could not refresh this thread.')
        return reason instanceof ProviderExecutionError ? (reason.error.retryAfterMs ?? null) : null
      }
    },
    initialLoadComplete,
  )

  useEffect(() => {
    setThreads([])
    setNextCursor(null)
    const next = listRequest.current + 1
    void load().then((retry) => {
      if (next !== listRequest.current) return
      recordRefresh(retry)
      setInitialLoadComplete(true)
    })
  }, [load, recordRefresh])
  useEffect(() => {
    const current = ++messageRequest.current
    if (props.source?.kind === 'mail-thread') {
      const target: MailThread = {
        vault: remote,
        provider: service.provider,
        account: service.account,
        id: props.source.id,
        subject: '',
        messageIds: [],
        folderIds: [],
        labelIds: [],
        unread: false,
      }
      setSelected(target)
      if (operations.has('messages')) {
        void execute(remote, service, 'messages', { threadId: target.id })
          .then((items) => {
            if (current === messageRequest.current) {
              setMessages(items)
              setSelected({ ...target, subject: items[0]?.subject ?? '' })
              if (!items.length) setError('Thread unavailable.')
            }
          })
          .catch((reason: unknown) => {
            if (current === messageRequest.current)
              reportFailure(reason, 'Could not open this thread.')
          })
      }
      return
    }
  }, [props.source, remote, service, operations])

  const open = async (thread: MailThread) => {
    const current = ++messageRequest.current
    setMessages([])
    setSelected(thread)
    if (!operations.has('messages')) return setMessages([])
    try {
      const result = await execute(remote, service, 'messages', { threadId: thread.id })
      if (current !== messageRequest.current) return
      setMessages(result)
      if (thread.unread && operations.has('triage'))
        await execute(remote, service, 'triage', { threadId: thread.id, action: 'read' })
    } catch (reason) {
      if (current === messageRequest.current) reportFailure(reason, 'Could not open this thread.')
    }
  }

  const triage = async (
    thread: MailThread,
    action: 'archive' | 'trash' | 'star' | 'unstar' | 'unread',
  ) => {
    if (!operations.has('triage')) return
    try {
      await execute(remote, service, 'triage', { threadId: thread.id, action })
      if (action === 'archive' || action === 'trash') {
        listRequest.current += 1
        messageRequest.current += 1
        setThreads((items) => items.filter((item) => item.id !== thread.id))
        if (selected?.id === thread.id) setSelected(null)
      }
    } catch (reason) {
      reportFailure(reason, 'Could not update this message.')
    }
  }

  const submit = async (send: boolean) => {
    if (!has(send ? 'send' : 'createDraft')) return
    const draft = composeDraft()
    const draftKey = JSON.stringify(draft)
    if (send && uncertainSends[draftKey]) return
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      const target = composeService.current
      if (send) await execute(remote, target, 'send', { draft })
      else await execute(remote, target, 'createDraft', { draft })
      if (!mounted.current) return
      setCompose(false)
      setTo('')
      setSubject('')
      setBody('')
    } catch (reason) {
      const unresolved: ProviderOperationError | undefined =
        reason instanceof ProviderExecutionError
          ? ['uncertain', 'submitted'].includes(reason.error.code)
            ? reason.error
            : undefined
          : composeService.current.provider === 'proton'
            ? { code: 'uncertain', message: 'Proton did not confirm the send.' }
            : undefined
      if (mounted.current && send && unresolved) {
        setUncertainSends((current) => ({ ...current, [draftKey]: unresolved }))
        setProviderError(null)
        setError(null)
      } else if (mounted.current) reportFailure(reason, 'Could not send this message.')
    } finally {
      submittingRef.current = false
      if (mounted.current) setSubmitting(false)
    }
  }

  useEffect(() => {
    const request = suggestionsRequest
    request.current++
    suggestionsController.current?.abort()
    suggestionsController.current = null
    setSuggestions([])
    return () => {
      request.current++
      suggestionsController.current?.abort()
      suggestionsController.current = null
    }
  }, [props.contacts, remote, service.account, service.provider])

  const suggest = async (value: string) => {
    suggestionsController.current?.abort()
    const controller = new AbortController()
    suggestionsController.current = controller
    const request = ++suggestionsRequest.current
    setSuggestions([])
    setContactsError(null)
    setTo(value)
    if (!props.contacts || value.trim() === '') {
      setSuggestions([])
      return
    }
    try {
      const found = await contactSuggestions(remote, props.contacts, value, controller.signal)
      if (request === suggestionsRequest.current && !controller.signal.aborted) {
        setSuggestions(found)
        setContactsError(null)
      }
    } catch (reason) {
      if (request === suggestionsRequest.current) {
        setSuggestions([])
        setContactsError(
          reason instanceof ProviderExecutionError
            ? reason.error
            : { code: 'unavailable', message: 'Contacts could not be searched.' },
        )
      }
    }
  }

  const cancelSuggestions = () => {
    suggestionsRequest.current++
    suggestionsController.current?.abort()
    suggestionsController.current = null
    setSuggestions([])
  }

  const handleCreateTask = () => {
    if (!selected || !canCreateTask) return
    void createMailTask(remote, selected.subject || 'Mail follow-up', {
      provider: service.provider,
      account: service.account,
      vault: remote,
      kind: 'mail-thread',
      id: selected.id,
    })
  }

  const currentDraftKey = JSON.stringify(composeDraft())
  return (
    <main className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b p-3">
        <span className="min-w-0 flex-1 truncate font-medium">
          {service.label ?? service.account}
        </span>
        {folders.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={folderId === item.id ? 'secondary' : 'ghost'}
            onClick={() => setFolder(item.id)}
          >
            {item.name}
          </Button>
        ))}
        <Input
          aria-label="Search mail"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="max-w-56"
        />
        {(has('createDraft') || has('send')) && (
          <IconButton
            label="Compose"
            onClick={() => {
              setFiles([])
              setReply(undefined)
              setSuggestions([])
              setTo('')
              setSubject('')
              setBody('')
              setError(null)
              composeService.current = service
              setCompose(true)
            }}
          >
            <SquarePen />
          </IconButton>
        )}
      </header>
      {providerError && (
        <>
          <RecoveryNotice error={providerError} operation="mail" retry={() => void load()} />
          {threads.length > 0 && (
            <p className="type-caption px-3 py-1 text-muted-foreground">
              Previously loaded mail is shown; it may be stale.
            </p>
          )}
        </>
      )}
      {error && (
        <>
          <p role="alert" className="px-3 py-2 text-destructive">
            {error}
          </p>
          {threads.length > 0 && (
            <p className="type-caption px-3 py-1 text-muted-foreground">
              Previously loaded mail is shown; it may be stale.
            </p>
          )}
        </>
      )}
      <div className="flex min-h-0 flex-1">
        <section aria-label="Mail threads" className="w-72 shrink-0 overflow-y-auto border-r">
          {threads.map((thread) => (
            <div key={thread.id} className="flex items-center border-b">
              <Button
                variant="ghost"
                className="h-auto min-w-0 flex-1 justify-start whitespace-normal text-left"
                onClick={() => void open(thread)}
              >
                <span className="truncate">{thread.subject || '(no subject)'}</span>
              </Button>
              {has('triage') && (
                <IconButton
                  label={'Archive ' + thread.subject}
                  onClick={() => void triage(thread, 'archive')}
                >
                  <Archive />
                </IconButton>
              )}
            </div>
          ))}
          {nextCursor !== null && (
            <Button variant="outline" className="m-3" onClick={() => void load(nextCursor)}>
              Load more
            </Button>
          )}
        </section>
        <section aria-label="Message" className="min-w-0 flex-1 overflow-y-auto p-4">
          {selected && (
            <>
              <h1 className="type-heading">{selected.subject || '(no subject)'}</h1>
              <div className="flex gap-2 py-3">
                {has('triage') && (
                  <IconButton label="Archive" onClick={() => void triage(selected, 'archive')}>
                    <Archive />
                  </IconButton>
                )}
                {has('triage') && (
                  <IconButton label="Trash" onClick={() => void triage(selected, 'trash')}>
                    <Trash2 />
                  </IconButton>
                )}
                {has('triage') && (
                  <IconButton label="Star" onClick={() => void triage(selected, 'star')}>
                    <Star />
                  </IconButton>
                )}
                {canCreateTask && (
                  <IconButton label="Create task" onClick={handleCreateTask}>
                    <ListTodo />
                  </IconButton>
                )}
                {(has('createDraft') || has('send')) && (
                  <IconButton
                    label="Reply"
                    onClick={() => {
                      setFiles([])
                      const parent = messages.at(-1)
                      setReply({ threadId: selected.id, messageId: parent?.id })
                      setBody('')
                      setSuggestions([])
                      setTo(parent?.from.address ?? '')
                      const original = parent?.subject ?? selected.subject
                      setSubject(
                        /^re:/iu.test(original.trim())
                          ? original
                          : original
                            ? 'Re: ' + original
                            : 'Re:',
                      )
                      setError(null)
                      composeService.current = service
                      setCompose(true)
                    }}
                  >
                    <Reply />
                  </IconButton>
                )}
                {(has('createDraft') || has('send')) && messages.length > 0 && (
                  <IconButton
                    label="Forward"
                    onClick={() => {
                      setReply(undefined)
                      setTo('')
                      setSuggestions([])
                      setSubject('Fwd: ' + selected.subject)
                      setFiles(messages.flatMap((m) => m.attachments))
                      setBody(messages.map((m) => m.bodyText ?? '').join('\n\n'))
                      setError(null)
                      composeService.current = service
                      setCompose(true)
                    }}
                  >
                    <Forward />
                  </IconButton>
                )}
              </div>
              {messages.map((message) => (
                <article key={message.id} className="border-t py-4">
                  <p className="type-caption text-muted-foreground">
                    {message.from.name ?? message.from.address}
                  </p>
                  <p className="whitespace-pre-wrap py-3">{message.bodyText}</p>
                  {message.attachments.map((file) => (
                    <p key={file.id} className="text-sm">
                      {file.filename}
                      {file.size === undefined ? '' : ` · ${file.size} bytes`}
                    </p>
                  ))}
                </article>
              ))}
            </>
          )}
        </section>
      </div>
      <Dialog
        open={compose}
        onOpenChange={(open) => {
          if (!submitting) {
            if (!open) cancelSuggestions()
            setCompose(open)
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New message</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="grid gap-3">
              <Input
                aria-label="To"
                value={to}
                onChange={(event) => void suggest(event.target.value)}
                list="mail-contact-suggestions"
              />
              <datalist id="mail-contact-suggestions">
                {suggestions.map((item) => (
                  <option key={item.address} value={item.address} label={item.name} />
                ))}
              </datalist>
              <Input
                aria-label="Subject"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
              />
              {files.map((file) => (
                <div
                  key={JSON.stringify([file.parentId, file.id])}
                  className="flex items-center gap-2"
                >
                  <span className="truncate">{file.filename}</span>
                  <IconButton
                    label={'Remove ' + file.filename}
                    onClick={() => setFiles((items) => items.filter((item) => item !== file))}
                  >
                    <X />
                  </IconButton>
                </div>
              ))}
              {contactsError && <RecoveryNotice error={contactsError} operation="contacts" />}
              {uncertainSends[currentDraftKey] && (
                <RecoveryNotice error={uncertainSends[currentDraftKey]} operation="send" />
              )}
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <Textarea
                aria-label="Message"
                value={body}
                onChange={(event) => setBody(event.target.value)}
              />
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={submitting}
              onClick={() => {
                cancelSuggestions()
                setCompose(false)
              }}
            >
              Cancel
            </Button>
            {has('createDraft') && (
              <Button variant="outline" disabled={submitting} onClick={() => void submit(false)}>
                Save draft
              </Button>
            )}
            {has('send') && (
              <Button
                disabled={submitting || Boolean(uncertainSends[currentDraftKey]) || !to.trim()}
                onClick={() => void submit(true)}
              >
                Send
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  )
}
