import { createHash } from 'node:crypto'
import type { MailDraft, ResourceScope } from '@holi/shared'
import { ProviderSyncError, type PluginCtx } from '../../../main/plugin-api'

export function guardProtonDispatch(
  ctx: Pick<PluginCtx, 'providerSyncPending' | 'setProviderSyncPending'>,
  { account, bindingId }: { account: string; bindingId: string },
) {
  let admission = Promise.resolve()
  const exclusively = <T>(work: () => Promise<T>) => {
    const result = admission.then(work)
    admission = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
  const pending = () => ctx.providerSyncPending('mail', account, bindingId)
  const persist = (items: unknown[]) =>
    ctx.setProviderSyncPending('mail', account, items, bindingId)
  return async (
    draft: Omit<MailDraft, keyof ResourceScope | 'id'>,
    submit: (admit: () => Promise<void>) => Promise<void>,
  ) => {
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          draft.threadId,
          draft.replyToMessageId,
          ...[draft.to, draft.cc, draft.bcc].map((group) =>
            group.map(({ address }) => address).sort(),
          ),
          draft.subject,
          draft.bodyText,
          draft.attachments.map(({ id, parentId }) => [parentId, id]),
        ]),
      )
      .digest('hex')
    await submit(() =>
      exclusively(async () => {
        const items = await pending()
        if (items.includes(key))
          throw new ProviderSyncError({
            code: 'uncertain',
            message:
              'This message may already have been sent. Check Proton Mail before trying again.',
          })
        await persist([...items, key])
      }),
    )
    await exclusively(async () => persist((await pending()).filter((item) => item !== key))).catch(
      () => undefined,
    )
  }
}
