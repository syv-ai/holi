import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProviderRegistration, ResourceScope } from '../../../main/plugin-api'
import type { MailDraft, ResourceContactAddress } from '@holi/shared'
import { ProviderSyncError } from '../../../main/plugin-api'
import { mailId, type protonMail } from './cli'
import { address, result, type FullMessage } from './mail-read'

type Draft = Omit<MailDraft, keyof ResourceScope | 'id'>
type DraftText = Omit<Draft, 'threadId' | 'attachments'>
type Run = (
  args: string[],
  signal: AbortSignal,
  options?: Parameters<typeof protonMail>[3],
) => Promise<unknown>

type Dispatch = (
  draft: Draft,
  submit: (admit: () => Promise<void>) => Promise<void>,
) => Promise<void>

function checkEnvelope(value: unknown, draft: Draft, sender: string, preview: boolean) {
  const envelope = value as Record<string, unknown> | null
  const matches = (key: 'to' | 'cc' | 'bcc') => {
    const received = envelope?.[key]
    return (
      Array.isArray(received) &&
      received.length === draft[key].length &&
      draft[key].every((item, index) => received[index] === item.address)
    )
  }
  if (
    envelope?.action !== 'sent' ||
    envelope.kind !== 'message' ||
    envelope.count !== 1 ||
    envelope.dry_run !== preview ||
    envelope.refused ||
    envelope.skipped ||
    envelope.limited ||
    envelope.from !== sender ||
    envelope.name !== draft.subject ||
    !matches('to') ||
    !matches('cc') ||
    !matches('bcc')
  )
    rejected(
      preview ? 'conflict' : 'uncertain',
      preview
        ? 'The Proton preview did not match this message. Nothing was sent.'
        : 'Proton did not confirm the change. Check Proton before trying again.',
    )
  if (!preview) {
    try {
      if (!Array.isArray(envelope.ids) || envelope.ids.length !== 1) throw new Error()
      mailId(envelope.ids[0])
    } catch {
      rejected('uncertain', 'Proton did not confirm the change. Check Proton before trying again.')
    }
  }
}

function rejected(
  code: 'invalid-input' | 'unsupported' | 'conflict' | 'uncertain',
  message: string,
): never {
  throw new ProviderSyncError({ code, message })
}

function recipient({ address: email, name }: ResourceContactAddress) {
  if (!/^[^\s,<>@]+@[^\s,<>@]+$/u.test(email) || /[\r\n\0]/u.test(name ?? ''))
    rejected('invalid-input', 'Enter a single valid email address for each recipient.')
  return name ? JSON.stringify(name) + ' <' + email + '>' : email
}

function recipients(draft: DraftText, clear = false) {
  return (['to', 'cc', 'bcc'] as const).flatMap((key) => {
    const values = draft[key].map((item) => '--' + key + '=' + recipient(item))
    return clear && !values.length ? ['--' + key + '='] : values
  })
}

function compose(draft: DraftText, clear = false) {
  if (/[\r\n\0]/u.test(draft.subject)) rejected('invalid-input', 'Enter a single-line subject.')
  return [...recipients(draft, clear), '--subject=' + draft.subject, '--body=-']
}

function confirmed(value: unknown, action: string, id?: string) {
  const answer = value as {
    action?: string
    count?: number
    dry_run?: boolean
    refused?: unknown
    skipped?: unknown
    ids?: unknown[]
  } | null
  if (
    answer?.action !== action ||
    answer.count !== 1 ||
    answer.dry_run !== false ||
    (id !== undefined && (answer.ids?.length !== 1 || answer.ids[0] !== id)) ||
    answer.refused ||
    answer.skipped
  )
    rejected('uncertain', 'Proton did not confirm the change. Check Proton before trying again.')
  return answer
}

function draftWritten(value: unknown, action: string) {
  try {
    return mailId(confirmed(value, action).ids?.[0])
  } catch {
    return rejected(
      'uncertain',
      'Proton did not confirm the draft. Check Drafts before trying again.',
    )
  }
}

async function forwarded<T>(
  draft: Draft,
  run: Run,
  signal: AbortSignal,
  submit: (args: string[]) => Promise<T>,
) {
  if (!draft.attachments.length) return submit([])
  if (draft.attachments.length > 20) rejected('invalid-input', 'Forward at most 20 attachments.')
  const dir = await mkdtemp(join(tmpdir(), 'holi-proton-mail-'))
  try {
    const args = []
    let total = 0
    for (const [index, attachment] of draft.attachments.entries()) {
      const message = mailId(attachment.parentId)
      const id = mailId(attachment.id)
      const listing = (await run(
        ['messages', 'attachments', 'list', '--include-inline', '--', message],
        signal,
      )) as { attachments?: { id: string; name: string; size: number }[] }
      const item = listing.attachments?.find((row) => row.id === id)
      if (!item) rejected('invalid-input', 'An attached file is no longer available.')
      if (item.size > 25 * 1024 * 1024 - total)
        rejected('invalid-input', 'Forward at most 25 MiB of attachments.')
      const bytes = await run(
        ['messages', 'attachments', 'download', '--dest=-', '--', message, id],
        signal,
        { binary: true },
      )
      if (!Buffer.isBuffer(bytes)) rejected('invalid-input', 'The attached file could not be read.')
      total += bytes.length
      if (total > 25 * 1024 * 1024)
        rejected('invalid-input', 'Forward at most 25 MiB of attachments.')
      const name = item.name.replace(/[\x00-\x1f<>:"/\\|?*]/gu, '_').replace(/[. ]+$/u, '')
      const folder = join(dir, String(index))
      await mkdir(folder, { mode: 0o700 })
      const path = join(
        folder,
        !name ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name) ||
          Buffer.byteLength(name) > 200
          ? 'attachment'
          : name,
      )
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx' })
      args.push('--attach=' + path)
    }
    return await submit(args)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined)
  }
}

export function mailWrites(scope: ResourceScope, run: Run, sender: string, dispatch?: Dispatch) {
  const send = async (draft: Draft, args: string[], signal: AbortSignal) => {
    const stop = args.indexOf('--')
    const at = stop < 0 ? args.length : stop
    const tail = args.slice(at)
    const flags = args.slice(0, at)
    const from = (email: string) => '--from=' + recipient({ address: email })
    const preview = await run(
      [...flags, ...(draft.threadId ? [] : [from(sender)]), '--dry-run', ...tail],
      signal,
      { input: draft.bodyText },
    )
    const approvedSender = draft.threadId ? (preview as { from?: unknown } | null)?.from : sender
    if (typeof approvedSender !== 'string')
      rejected('conflict', 'Proton could not identify the reply address. Nothing was sent.')
    checkEnvelope(preview, draft, approvedSender, true)
    const submit = async (beforeDispatch?: () => Promise<void>) => {
      checkEnvelope(
        await run([...flags, from(approvedSender), ...tail], signal, {
          write: true,
          input: draft.bodyText,
          beforeDispatch,
        }),
        draft,
        approvedSender,
        false,
      )
    }
    if (dispatch) await dispatch(draft, submit)
    else await submit()
  }
  const replyTarget = async (draft: Draft, signal: AbortSignal) => {
    const thread = mailId(draft.threadId)
    const parentId = mailId(draft.replyToMessageId)
    const conversation = (await run(
      ['conversations', 'get', '--dry-run', '--', thread],
      signal,
    )) as { messages?: FullMessage[]; skipped?: unknown }
    const parent = conversation.messages?.find((message) => message.id === parentId)
    if (!parent || conversation.skipped)
      rejected('conflict', 'The message you replied to is not available. Nothing was sent.')
    return { parent, parentId }
  }
  const update = async (
    id: string,
    draft: DraftText,
    signal: AbortSignal,
    additions: Draft['attachments'] = [],
  ) => {
    const previous = await readDraft(id, signal)
    if (previous.mime_type?.startsWith('text/html'))
      rejected('unsupported', 'Edit HTML drafts in Proton Mail.')
    await forwarded({ ...draft, attachments: additions }, run, signal, async (attachments) => {
      confirmed(
        await run(['drafts', 'update', ...compose(draft, true), ...attachments, '--', id], signal, {
          write: true,
          input: draft.bodyText,
        }),
        'updated',
      )
    })
    const attachments = (previous.attachments ?? []).map((item) => ({ id: item.id, parentId: id }))
    return { ...scope, ...draft, id, attachments: [...attachments, ...additions] }
  }
  const create = async (draft: Draft, signal: AbortSignal) => {
    const flags = compose(draft)
    if (draft.threadId) {
      const { parentId } = await replyTarget(draft, signal)
      if (!draft.to.length) rejected('invalid-input', 'Choose a To recipient for the reply.')
      const id = draftWritten(
        await run(
          [
            'messages',
            'reply',
            '--draft',
            '--no-quote',
            '--no-signature',
            '--html=false',
            '--body=-',
            ...recipients(draft),
            '--',
            parentId,
          ],
          signal,
          { write: true, input: draft.bodyText },
        ),
        'saved',
      )
      return update(id, draft, signal, draft.attachments)
    }
    const id = await forwarded(draft, run, signal, async (attachments) =>
      draftWritten(
        await run(['drafts', 'create', '--no-signature', ...flags, ...attachments], signal, {
          write: true,
          input: draft.bodyText,
        }),
        'created',
      ),
    )
    return { ...scope, ...draft, id }
  }
  const readDraft = async (id: string, signal: AbortSignal): Promise<FullMessage> => {
    await run(['drafts', 'update', '--dry-run', '--', id], signal)
    const value = (await run(
      ['messages', 'get', '--render=raw', '--dry-run', '--', id],
      signal,
    )) as FullMessage
    if (
      value?.id !== id ||
      !value.from ||
      typeof value.body !== 'string' ||
      typeof value.subject !== 'string'
    )
      rejected('invalid-input', 'The draft could not be fully read.')
    return value
  }
  const review = async (id: string, signal: AbortSignal) => {
    const value = await readDraft(id, signal)
    const addresses = (items: FullMessage['to']) =>
      (items ?? []).map((item) => address(item).address)
    const snapshot = {
      sender: address(value.from).address,
      to: addresses(value.to),
      cc: addresses(value.cc),
      bcc: addresses(value.bcc),
      subject: value.subject,
      body: value.body,
      attachments: (value.attachments ?? []).map(({ name }) => name),
    }
    return {
      ...snapshot,
      fingerprint: createHash('sha256')
        .update(JSON.stringify([id, snapshot, value.mime_type, value.attachments]))
        .digest('hex'),
    }
  }
  return {
    createDraft: ({ draft }, signal) => result(() => create(draft, signal)),
    updateDraft: ({ draftId, draft }, signal) =>
      result(() => update(mailId(draftId), draft, signal)),
    reviewDraft: ({ draftId }, signal) => result(() => review(mailId(draftId), signal)),
    send: (request, signal) =>
      result(async () => {
        if (request.draft) {
          const draft = structuredClone(request.draft)
          if (!draft.to.length && !draft.cc.length && !draft.bcc.length)
            rejected('invalid-input', 'Choose at least one recipient.')
          if (!draft.subject) rejected('invalid-input', 'Enter a subject before sending.')
          if (!draft.threadId) {
            if (draft.replyToMessageId) rejected('invalid-input', 'Choose a reply thread.')
            await forwarded(draft, run, signal, (attachments) =>
              send(
                draft,
                ['messages', 'send', '--no-signature', ...compose(draft), ...attachments],
                signal,
              ),
            )
            return
          }
          if (!draft.to.length) rejected('invalid-input', 'Choose a To recipient for the reply.')
          const { parent, parentId } = await replyTarget(draft, signal)
          const subject = /^re:/iu.test(parent.subject.trim())
            ? parent.subject
            : parent.subject
              ? 'Re: ' + parent.subject
              : 'Re:'
          if (draft.subject !== subject)
            rejected('unsupported', 'Use the original reply subject or send a new message.')
          await forwarded(draft, run, signal, async (attachments) => {
            const args = [
              'messages',
              'reply',
              '--no-quote',
              '--no-signature',
              '--html=false',
              '--body=-',
              ...recipients(draft),
              ...attachments,
              '--',
              parentId,
            ]
            await send(draft, args, signal)
          })
          return
        }
        const id = mailId(request.draftId)
        if (
          !request.expectedFingerprint ||
          (await review(id, signal)).fingerprint !== request.expectedFingerprint
        )
          rejected('conflict', 'The draft has changed. Review it again before sending.')
        rejected(
          'unsupported',
          'Send saved drafts in Proton Mail. Proton CLI cannot bind the send to the reviewed draft version.',
        )
      }),
    triage: ({ threadId, action }, signal) =>
      result(async () => {
        const id = mailId(threadId)
        const [args, expected] =
          action === 'archive' || action === 'restore' || action === 'untrash'
            ? ([
                ['move', '--into=' + (action === 'archive' ? 'archive' : 'inbox')],
                'moved',
              ] as const)
            : action === 'read' || action === 'unread'
              ? ([['mark', action], 'marked_' + action] as const)
              : ([
                  [action],
                  action === 'trash' ? 'trashed' : action === 'star' ? 'starred' : 'unstarred',
                ] as const)
        confirmed(
          await run(['conversations', ...args, '--', id], signal, { write: true }),
          expected,
          id,
        )
      }),
  } satisfies Pick<
    Required<ProviderRegistration<'mail'>['operations']>,
    'createDraft' | 'updateDraft' | 'reviewDraft' | 'send' | 'triage'
  >
}
