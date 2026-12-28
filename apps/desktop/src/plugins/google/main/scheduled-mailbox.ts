import { GoogleApi } from './api'
import { readDraft, sendDraft } from './gmail'
import { ScheduledSendNotDispatched, type ScheduledMailbox } from './scheduled-send'
import type { GoogleAccountsManager } from './accounts'

const GONE = 'That Google account is no longer connected.'

export function scheduledMailboxes(deps: {
  accounts: Pick<GoogleAccountsManager, 'bindingFor'>
  fetch?: typeof globalThis.fetch
}): (remote: string, connectionId: string) => Promise<ScheduledMailbox | null> {
  return async (remote, connectionId) => {
    const binding = await deps.accounts.bindingFor(remote, connectionId)
    if (binding === null || binding.session.accountSub !== connectionId) return null
    const { session } = binding
    const fetch = deps.fetch ?? globalThis.fetch
    return {
      isCurrent: binding.isCurrent,
      readDraft: (draftId, signal) =>
        readDraft(
          new GoogleApi({
            accessToken: () => session.getAccessToken(),
            fetch,
            untilDispatched: signal,
          }),
          draftId,
        ),
      sendDraft: async (draftId, ready, signal, dispatched) => {
        let written = false
        const api = new GoogleApi({
          accessToken: () => session.getAccessToken(),
          untilDispatched: signal,
          assertRequest: () => {
            if (!binding.isCurrent()) throw new Error(GONE)
          },
          prepareWrite: ready,
          fetch: (input, init) => {
            written = true
            const pending = fetch(input, init)
            dispatched?.()
            return pending
          },
        })
        try {
          await sendDraft(api, draftId)
        } catch (error) {
          if (written || error instanceof ScheduledSendNotDispatched) throw error
          throw new ScheduledSendNotDispatched('Holi could not reach Google.')
        }
      },
    }
  }
}

export function holdScheduledOnAccountChange(
  accounts: Pick<GoogleAccountsManager, 'onChange'>,
  sends: { holdConnection(connectionId: string): Promise<void> },
  log: (message: string) => void,
): void {
  accounts.onChange(async (connectionId) => {
    if (connectionId === null) return
    await sends.holdConnection(connectionId).catch((error) => log(`hold: ${String(error)}`))
  })
}
