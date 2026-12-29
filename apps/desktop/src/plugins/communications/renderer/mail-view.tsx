import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useHasCapability } from '@/plugin-api'
import type { MailDraft, MailMessage, MailThread } from '@holi/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  contactSuggestions,
  createTask as createMailTask,
  execute,
  type ServiceProps,
} from './service-cap'

type Folder = 'inbox' | 'sent' | 'drafts' | 'starred'
type DraftInput = Omit<MailDraft, 'vault' | 'provider' | 'account' | 'id'>

export function MailView(props: ServiceProps<'mail'>) {
  const { service, remote } = props
  const has = (operation: string) => operations.has(operation)
  const [folder, setFolder] = useState<Folder>('inbox')
  const [threads, setThreads] = useState<MailThread[]>([])
  const [folders, setFolders] = useState<{ id: string; name: string; role?: string }[]>([])
  const [selected, setSelected] = useState<MailThread | null>(null)
  const [messages, setMessages] = useState<MailMessage[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [compose, setCompose] = useState(false)
  const [to, setTo] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const messageRequest = useRef(0)
  const operations = useMemo(() => new Set<string>(service.operations), [service])
  const canCreateTask = useHasCapability('tasks.create')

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

  const load = useCallback(
    async (after?: string) => {
      if (!operations.has('threads')) return
      try {
        setError(null)
        const page = await execute(remote, service, 'threads', {
          folderId:
            folder === 'starred' ? undefined : folders.find((item) => item.role === folder)?.id,
          query: query || undefined,
          cursor: after,
          limit: 30,
        })
        setThreads((current) => (after ? [...current, ...page.items] : page.items))
        setNextCursor(page.nextCursor)
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Could not load mail.')
      }
    },
    [folder, folders, operations, query, remote, service],
  )

  useEffect(() => {
    const current = ++messageRequest.current
    setThreads([])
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
            if (current === messageRequest.current) setMessages(items)
          })
          .catch((reason: unknown) => {
            if (current === messageRequest.current)
              setError(reason instanceof Error ? reason.message : 'Could not open this thread.')
          })
      }
      return
    }
    setSelected(null)
    void load()
  }, [folder, query, service, props.source, remote, operations, load])

  const open = async (thread: MailThread) => {
    const current = ++messageRequest.current
    setSelected(thread)
    if (!operations.has('messages')) return setMessages([])
    try {
      const result = await execute(remote, service, 'messages', { threadId: thread.id })
      if (current === messageRequest.current) setMessages(result)
      if (thread.unread && operations.has('triage'))
        await execute(remote, service, 'triage', { threadId: thread.id, action: 'read' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not open this thread.')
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
        setThreads((items) => items.filter((item) => item.id !== thread.id))
        if (selected?.id === thread.id) setSelected(null)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update this message.')
    }
  }

  const submit = async (send: boolean) => {
    if (!has('createDraft') || (send && !has('send'))) return
    const draft: DraftInput = {
      to: to
        .split(',')
        .map((address) => ({ address: address.trim() }))
        .filter((address) => address.address),
      cc: [],
      bcc: [],
      subject,
      bodyText: body,
      attachments: [],
    }
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      const saved = await execute(remote, service, 'createDraft', { draft })
      if (send) await execute(remote, service, 'send', { draftId: saved.id })
      setCompose(false)
      setTo('')
      setSubject('')
      setBody('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send this message.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const suggest = async (value: string) => {
    setTo(value)
    if (!props.contacts || value.trim() === '') return setSuggestions([])
    try {
      const found = await contactSuggestions(remote, props.contacts, value)
      setSuggestions(
        found.map((contact) =>
          contact.name ? `${contact.name} <${contact.address}>` : contact.address,
        ),
      )
    } catch {
      setSuggestions([])
    }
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

  return (
    <main className="flex h-full min-h-0 flex-col overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b p-3">
        <span className="min-w-0 flex-1 truncate font-medium">{service.account}</span>
        {folders.map((item) => (
          <Button
            key={item.id}
            size="sm"
            variant={
              folders.find((candidate) => candidate.role === folder)?.id === item.id
                ? 'secondary'
                : 'ghost'
            }
            onClick={() => setFolder((item.role as Folder | undefined) ?? 'inbox')}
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
        {has('createDraft') && (
          <Button
            onClick={() => {
              setTo('')
              setSubject('')
              setBody('')
              setCompose(true)
            }}
          >
            Compose
          </Button>
        )}
      </header>
      {error && (
        <p role="alert" className="px-3 py-2 text-destructive">
          {error}
        </p>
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
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Archive ${thread.subject}`}
                  onClick={() => void triage(thread, 'archive')}
                >
                  ⌑
                </Button>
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
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void triage(selected, 'archive')}
                  >
                    Archive
                  </Button>
                )}
                {has('triage') && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void triage(selected, 'trash')}
                  >
                    Trash
                  </Button>
                )}
                {has('triage') && (
                  <Button size="sm" variant="outline" onClick={() => void triage(selected, 'star')}>
                    Star
                  </Button>
                )}
                {canCreateTask && (
                  <Button size="sm" variant="outline" onClick={handleCreateTask}>
                    Create task
                  </Button>
                )}
                {has('createDraft') && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTo(messages.at(-1)?.from.address ?? '')
                      setSubject(`Re: ${selected.subject}`)
                      setCompose(true)
                    }}
                  >
                    Reply
                  </Button>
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
      {compose && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New message"
          className="fixed inset-0 z-50 grid place-items-center bg-background/80 p-4"
        >
          <section className="flex w-full max-w-xl flex-col gap-3 rounded-lg border bg-background p-4">
            <h2 className="type-title">New message</h2>
            <Input
              aria-label="To"
              value={to}
              onChange={(event) => void suggest(event.target.value)}
              list="mail-contact-suggestions"
            />
            <datalist id="mail-contact-suggestions">
              {suggestions.map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
            <Input
              aria-label="Subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
            />
            <Textarea
              aria-label="Message"
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCompose(false)}>
                Cancel
              </Button>
              <Button variant="outline" disabled={submitting} onClick={() => void submit(false)}>
                Save draft
              </Button>
              {has('send') && (
                <Button disabled={submitting} onClick={() => void submit(true)}>
                  Send
                </Button>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  )
}
