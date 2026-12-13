import { useState, type CSSProperties, type ReactNode } from 'react'
import { toast } from 'sonner'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  MailOpenIcon,
  MailXIcon,
  PaperclipIcon,
  SquarePlusIcon,
} from 'lucide-react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { PaneToolbar } from '@/composites/pane-toolbar'
import { LabelBadge } from '@/composites/label-badge'
import { MailLabelsMenu } from '../mail-labels-menu'
import { useMailLabels } from '../use-mail-labels'
import { MAIL_LABEL_NAMES } from '../../shared/mail-labels'
import { messageStamp } from '../mail-stamp'
import type { MailAddress, MailAttachment, ThreadMessage } from '../mail-types'
import { SandboxedHtml } from '../sandboxed-html'
import { fileSize, initialsOf } from './data'
import { isPlainAddress } from '../summarize-prompt'
import { useErrorToast } from '../use-error-toast'
import { MailInvitation } from './mail-invitation'
import { messageOf } from '../google-errors'
import {
  useAttachmentActions,
  type AttachmentActions,
  type AttachmentRef,
} from './use-attachment-actions'
import type { MailState } from './use-mail'
import { cn, openExternal } from '@/plugin-api'

export interface AddressActions {
  compose: (address: MailAddress) => void
  filter: (email: string) => void
  newEvent: (address: MailAddress) => void
  startSession: ((address: MailAddress) => void) | null
}

export function MailReader({
  mail,
  composer,
  onCompose,
  standaloneComposer = null,
  visible,
  accountSub,
  addressActions,
}: {
  mail: MailState
  composer: ReactNode
  onCompose: () => void
  standaloneComposer?: ReactNode
  visible: boolean
  accountSub: string | null
  addressActions: AddressActions
}) {
  const reader = mail.reader
  const labels = useMailLabels({
    remote: mail.remote,
    accountSub,
    ids: reader.kind === 'ready' && standaloneComposer === null ? [reader.thread.id] : [],
  })
  const attachmentActions = useAttachmentActions()
  useErrorToast(
    'mail-thread-refresh',
    mail.threadError === null ? null : `Couldn’t refresh this thread. ${mail.threadError}`,
    { action: { label: 'Retry', onClick: mail.reloadThread } },
  )

  if (standaloneComposer !== null) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">{standaloneComposer}</div>
    )
  }

  if (reader.kind === 'idle') {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MailOpenIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>Pick a thread to read it</EmptyTitle>
          <EmptyDescription>Or start a new message.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="xs" onClick={onCompose}>
            <SquarePlusIcon aria-hidden="true" />
            Compose
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  if (reader.kind === 'loading') {
    return (
      <div role="status" aria-label="Loading the thread" className="flex flex-col gap-4 p-4">
        <div className="flex items-center gap-2.5">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-1/4" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-5/6" />
        <Skeleton className="h-3 w-2/3" />
      </div>
    )
  }

  if (reader.kind === 'error') {
    return (
      <Empty role="alert" className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MailXIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>Couldn’t open this thread</EmptyTitle>
          <EmptyDescription>{reader.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="xs" onClick={mail.reloadThread}>
            Try again
          </Button>
        </EmptyContent>
      </Empty>
    )
  }

  const { thread } = reader
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PaneToolbar>
        <MailLabelsMenu
          key={`${mail.remote}:${accountSub}:${thread.id}:${visible}`}
          control={labels}
          threadId={thread.id}
        />
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {labels.get(thread.id)?.labels.map((label) => (
            <LabelBadge key={label} name={MAIL_LABEL_NAMES[label]} />
          ))}
        </div>
      </PaneToolbar>
      <div className="flex flex-col px-4 pb-8">
        {mail.threadRefreshing ? (
          <div role="status" aria-label="Refreshing the thread" className="py-4">
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : visible && mail.threadError === null ? (
          <MailInvitation
            thread={thread}
            hasInvite={mail.openRow?.hasInvite === true}
            generation={mail.threadGeneration}
            isCurrentGeneration={mail.isCurrentThreadGeneration}
          />
        ) : null}
        {composer}
        {thread.messages.map((message, index) => (
          <MessageBlock
            key={message.id}
            message={message}
            threadUrl={thread.webUrl}
            hintOwner={`account:${accountSub ?? 'no-account'}:thread:${thread.id}:visible:${visible}`}
            initiallyOpen={index === thread.messages.length - 1}
            position={index + 1}
            total={thread.messages.length}
            visible={visible}
            addressActions={addressActions}
            attachmentActions={attachmentActions}
          />
        ))}
      </div>
    </div>
  )
}

function MessageBlock({
  message,
  threadUrl,
  hintOwner,
  initiallyOpen,
  position,
  total,
  visible,
  addressActions,
  attachmentActions,
}: {
  message: ThreadMessage
  threadUrl: string
  hintOwner: string
  initiallyOpen: boolean
  position: number
  total: number
  visible: boolean
  addressActions: AddressActions
  attachmentActions: AttachmentActions
}) {
  const [expanded, setExpanded] = useState(initiallyOpen)

  return (
    <Collapsible asChild open={expanded} onOpenChange={setExpanded}>
      <article className="border-border/60 flex flex-col gap-3 border-b py-4 last:border-0">
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="row"
            aria-label={`${expanded ? 'Collapse' : 'Expand'} message ${position} of ${total} from ${message.from.name}`}
            className="w-full"
          >
            <Avatar>
              <AvatarFallback className="text-xs font-semibold">
                {initialsOf(message.from.name, message.from.email)}
              </AvatarFallback>
            </Avatar>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <span className="type-body truncate font-semibold">{message.from.name}</span>
                {message.from.email !== '' && (
                  <span className="type-caption hidden truncate md:inline">
                    {message.from.email}
                  </span>
                )}
              </span>
              {!expanded && (
                <span className="type-caption truncate">{message.body.slice(0, 200)}</span>
              )}
            </span>
            <span className="type-caption flex shrink-0 items-center gap-2 tabular-nums">
              {total > 1 && (
                <span>
                  {position}/{total}
                </span>
              )}
              <span>{messageStamp(message.date)}</span>
              {expanded ? (
                <ChevronDownIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <ChevronRightIcon className="size-3.5" aria-hidden="true" />
              )}
            </span>
          </Button>
        </CollapsibleTrigger>

        {}
        <CollapsibleContent>
          <div className="flex flex-col gap-3 md:pl-10.5">
            <MessageAddresses
              message={message}
              actions={addressActions}
              menuKey={visible ? 'visible' : 'hidden'}
            />
            <Attachments
              messageId={message.id}
              attachments={message.attachments}
              webUrl={threadUrl}
              actions={attachmentActions}
              menuKey={visible ? 'visible' : 'hidden'}
            />
            <MessageBody message={message} threadUrl={threadUrl} hintOwner={hintOwner} />
          </div>
        </CollapsibleContent>
      </article>
    </Collapsible>
  )
}

function MessageAddresses({
  message,
  actions,
  menuKey,
}: {
  message: ThreadMessage
  actions: AddressActions
  menuKey: string
}) {
  const rows: { label: string; addresses: MailAddress[] }[] = [
    { label: 'From', addresses: [message.from] },
    { label: 'To', addresses: message.to },
    { label: 'Cc', addresses: message.cc },
    { label: 'Bcc', addresses: message.bcc },
  ]
  const shown = rows
    .map((row) => ({ ...row, addresses: row.addresses.filter((a) => a.email !== '') }))
    .filter((row) => row.addresses.length > 0)
  if (shown.length === 0) return null
  return (
    <dl
      className="type-caption grid grid-cols-(--meta-cols) gap-x-2 gap-y-0.5"
      style={{ '--meta-cols': 'auto 1fr' } as CSSProperties}
    >
      {shown.map((row) => (
        <div key={row.label} className="col-span-2 grid grid-cols-subgrid">
          <dt>{row.label}</dt>
          <dd className="flex min-w-0 flex-wrap gap-x-1">
            {row.addresses.map((address, index) => (
              <span key={`${address.email}:${index}`} className="min-w-0 break-words">
                <AddressMenu
                  key={menuKey}
                  address={address}
                  actions={actions}
                  label={`${row.label} ${address.email}`}
                />
                {index < row.addresses.length - 1 && ','}
              </span>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function AddressMenu({
  address,
  actions,
  label,
}: {
  address: MailAddress
  actions: AddressActions
  label: string
}) {
  const shown =
    address.name !== '' && address.name !== address.email
      ? `${address.name} <${address.email}>`
      : address.email
  const plain = isPlainAddress(address.email)
  const name = address.name !== '' ? address.name : address.email
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="quiet" size="inline" aria-label={label}>
          {shown}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => actions.compose(address)}>
          Compose new email to {name}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() =>
            void navigator.clipboard
              .writeText(address.email)
              .catch(() => toast.error('Could not copy the address.'))
          }
        >
          Copy address
        </DropdownMenuItem>
        {plain && (
          <DropdownMenuItem onSelect={() => actions.filter(address.email)}>
            Filter inbox to {name}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => actions.newEvent(address)}>
          New event with {name}
        </DropdownMenuItem>
        {plain && actions.startSession !== null && (
          <DropdownMenuItem onSelect={() => actions.startSession?.(address)}>
            Start session about {name}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function MessageBody({
  message,
  threadUrl,
  hintOwner,
}: {
  message: ThreadMessage
  threadUrl: string
  hintOwner: string
}) {
  if (message.html === null) {
    return <p className="text-sm break-words whitespace-pre-wrap">{message.body}</p>
  }
  return (
    <SandboxedHtml
      html={message.html}
      label={`Message from ${message.from.name}`}
      identity={{ key: message.id, sender: message.from.email }}
      hintScope={`${hintOwner}:url:${threadUrl}:message:${message.id}`}
      mailHints
    />
  )
}

function Attachments({
  messageId,
  attachments,
  webUrl,
  actions,
  menuKey,
}: {
  messageId: string
  attachments: MailAttachment[]
  webUrl: string
  actions: AttachmentActions
  menuKey: string
}) {
  if (attachments.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {attachments.map((attachment, index) => (
        <AttachmentButton
          key={`${attachment.filename}:${index}`}
          target={{ messageId, index, attachment }}
          webUrl={webUrl}
          actions={actions}
          menuKey={menuKey}
        />
      ))}
    </div>
  )
}

function AttachmentButton({
  target,
  webUrl,
  actions,
  menuKey,
}: {
  target: AttachmentRef
  webUrl: string
  actions: AttachmentActions
  menuKey: string
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const { filename, size } = target.attachment
  const run = (act: (ref: AttachmentRef) => Promise<void>, failure: string) => {
    setState('busy')
    act(target).then(
      () => setState('idle'),
      (err: unknown) => {
        setState('failed')
        toast.error(failure, { description: messageOf(err, 'Try again in a moment.') })
      },
    )
  }
  const open = () => run(actions.open, `Couldn’t open “${filename}”.`)
  const startSession = actions.startSession
  return (
    <ButtonGroup>
      <Button
        variant="outline"
        size="xs"
        onClick={open}
        disabled={state === 'busy'}
        className="max-w-60"
      >
        {state === 'busy' ? (
          <Spinner />
        ) : (
          <PaperclipIcon
            aria-hidden="true"
            className={cn(state === 'failed' && 'text-destructive')}
          />
        )}
        <span className="truncate">{filename}</span>
        <span className="text-muted-foreground hidden shrink-0 md:inline-block">
          ({fileSize(size)})
        </span>
      </Button>
      <DropdownMenu key={menuKey}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon-xs" aria-label={`More for ${filename}`}>
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={state === 'busy'} onSelect={open}>
            Open in Holi
          </DropdownMenuItem>
          {startSession !== null && (
            <DropdownMenuItem
              disabled={state === 'busy'}
              onSelect={() => run(startSession, `Couldn’t start a session with “${filename}”.`)}
            >
              Start session with it
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => openExternal(webUrl)}>Open in Gmail</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}
