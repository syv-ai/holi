import { join } from 'node:path'
import { createMailLabels } from './mail-labels'
import { createMailLabelClassifierState } from './mail-label-classifier-state'
import { createGoogleData, type GoogleData } from './data'
import { createMailInvitationSession } from './mail-invitation-session'
import { createMailInvitationStore } from './mail-invitation-store'
import { createMailAttention, type MailAttention } from './mail-attention'
import { createMailMarkerStore } from './markers'
import { openGoogleCache } from './cache'
import { accountApi } from './account-api'
import { GoogleApi } from './api'
import { readDraft } from './gmail'
import {
  createScheduledSends,
  ScheduledSendNotDispatched,
  type ScheduledSends,
} from './scheduled-send'
import type { GoogleSession } from './session'
import type { GoogleAccountsManager } from './accounts'
import type { SafeStorageLike } from './token-store'

export type GoogleOwner = {
  accounts: GoogleAccountsManager
  mailInvitations: ReturnType<typeof createMailInvitationSession>
  dataForSession: (session: GoogleSession) => GoogleData
  mailLabels: ReturnType<typeof createMailLabels>
  mailAttention: MailAttention
  scheduledSends: ScheduledSends
}
const owners = new Map<string, Promise<GoogleOwner>>()

export async function getGoogleOwner(
  userData: string,
  credentials: SafeStorageLike,
): Promise<GoogleOwner> {
  let ownerPromise = owners.get(userData)
  if (ownerPromise === undefined) {
    ownerPromise = (async () => {
      const { createGoogleAccountsManager } = await import('./electron')
      const accounts = await createGoogleAccountsManager(userData, credentials)
      const mailLabels = createMailLabels(userData)
      const classifierState = createMailLabelClassifierState(userData)
      const bySub = new Map<string, { data: GoogleData; session: GoogleSession }>()
      const markersBySub = new Map<string, ReturnType<typeof createMailMarkerStore>>()
      const mailAttention = createMailAttention({
        sessionFor: (remote) => accounts.sessionFor(remote),
        grantFor: (session) => session.grantIdentity,
        bindingFor: async (remote, session) => {
          const binding = await accounts.bindingFor(remote, session.accountSub ?? undefined)
          if (binding === null || binding.session !== session) return null
          return { revision: binding.revision, isCurrent: binding.isCurrent }
        },
        apiFor: (session) => {
          const sub = session.accountSub
          if (sub === null) throw new Error('that Google account is no longer connected')
          return accountApi(sub, (accountSub) => accounts.sessionForSub(accountSub))()
        },
      })
      const dataForSession = (session: GoogleSession): GoogleData => {
        const sub = session.accountSub
        if (sub === null || accounts.sessionForSub(sub) !== session)
          throw new Error('that Google account is no longer connected')
        const held = bySub.get(sub)
        if (held?.session === session) return held.data
        if (held !== undefined) throw new Error('the Google account session is changing')
        if (!/^[A-Za-z0-9_-]+$/.test(sub)) throw new Error(`unusable Google account id: ${sub}`)
        const cache = openGoogleCache(join(userData, `google-cache-${sub}.db`))
        cache.ensureShape()
        const data = createGoogleData({
          api: accountApi(sub, (accountSub) =>
            bySub.get(accountSub)?.session === session &&
            accounts.sessionForSub(accountSub) === session
              ? session
              : null,
          ),
          cache,
          markers:
            markersBySub.get(sub) ??
            (() => {
              const markers = createMailMarkerStore(userData, sub)
              markersBySub.set(sub, markers)
              return markers
            })(),
        })
        bySub.set(sub, { data, session })
        return data
      }
      accounts.onChange(async (sub, reason) => {
        try {
          if (sub === null) return
          if (bySub.get(sub)?.session === accounts.sessionForSub(sub)) return
          bySub.get(sub)?.data.forget()
          bySub.delete(sub)
          if (!/^[A-Za-z0-9_-]+$/.test(sub)) return
          try {
            if (reason === 'removed') {
              const markers = markersBySub.get(sub) ?? createMailMarkerStore(userData, sub)
              markersBySub.delete(sub)
              await Promise.all([
                markers.purge(),
                mailLabels.purge(sub),
                classifierState.purge(sub),
              ])
            }
          } catch (error) {
            throw new Error(
              `Google account was removed, but personal mail state could not be deleted: ${String(error)}`,
            )
          } finally {
            const retired = openGoogleCache(join(userData, `google-cache-${sub}.db`))
            retired.retire()
          }
        } finally {
          if (reason === 'expired') {
            void mailAttention
              .refresh({ drain: false })
              .catch((error) => console.warn(`[google mail attention] refresh: ${String(error)}`))
          } else {
            await mailAttention.refresh()
          }
        }
      })
      const scheduledSends = createScheduledSends({
        userData,
        mailbox: async (remote, connectionId) => {
          const binding = await accounts.bindingFor(remote, connectionId)
          if (binding === null || binding.session.accountSub !== connectionId) return null
          const { session } = binding
          return {
            isCurrent: binding.isCurrent,
            readDraft: (draftId) =>
              readDraft(new GoogleApi({ accessToken: () => session.getAccessToken() }), draftId),
            sendDraft: async (draftId) => {
              await session.getAccessToken().catch(() => {
                throw new ScheduledSendNotDispatched('Holi could not reach Google.')
              })
              if (!binding.isCurrent())
                throw new ScheduledSendNotDispatched('That Google account is no longer connected.')
              await dataForSession(session).sendMail({
                draftId,
                mail: { to: [], subject: '', body: '' },
              })
            },
          }
        },
      })
      accounts.onChange(async (connectionId) => {
        if (connectionId === null) return
        await scheduledSends
          .holdConnection(connectionId)
          .catch((error) => console.warn(`[google scheduled send] hold: ${String(error)}`))
      })
      return {
        accounts,
        dataForSession,
        scheduledSends,
        mailAttention,
        mailLabels,
        mailInvitations: createMailInvitationSession(createMailInvitationStore(userData)),
      }
    })()
    owners.set(userData, ownerPromise)
    void ownerPromise.catch(() => owners.delete(userData))
  }

  return ownerPromise
}
