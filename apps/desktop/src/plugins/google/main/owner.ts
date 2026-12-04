import { join } from 'node:path'
import { createGoogleData, type GoogleData } from './data'
import { createMailInvitationSession } from './mail-invitation-session'
import { createMailInvitationStore } from './mail-invitation-store'
import { createMailAttention, type MailAttention } from './mail-attention'
import { createMailMarkerStore } from './markers'
import { openGoogleCache } from './cache'
import { accountApi } from './account-api'
import type { GoogleSession } from './session'
import type { GoogleAccountsManager } from './accounts'

export type GoogleOwner = {
  accounts: GoogleAccountsManager
  mailInvitations: ReturnType<typeof createMailInvitationSession>
  dataForSession: (session: GoogleSession) => GoogleData
  mailAttention: MailAttention
}
// Activated views and the background reminder worker share one account owner
// and its single account-change listener per Electron user-data directory.
const owners = new Map<string, Promise<GoogleOwner>>()

export async function getGoogleOwner(userData: string): Promise<GoogleOwner> {
  let ownerPromise = owners.get(userData)
  if (ownerPromise === undefined) {
    ownerPromise = (async () => {
      const { createGoogleAccountsManager } = await import('./electron')
      const accounts = await createGoogleAccountsManager(userData)
      const bySub = new Map<string, { data: GoogleData; session: GoogleSession }>()
      const markersBySub = new Map<string, ReturnType<typeof createMailMarkerStore>>()
      const mailAttention = createMailAttention({
        sessionFor: (remote) => accounts.sessionFor(remote),
        grantFor: (session) => session.grantIdentity,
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
        // `sub` becomes a filename. It is a numeric string from Google today, but
        // build a path out of it only after saying so.
        if (!/^[A-Za-z0-9_-]+$/.test(sub)) throw new Error(`unusable Google account id: ${sub}`)
        const cache = openGoogleCache(join(userData, `google-cache-${sub}.db`))
        cache.ensureShape()
        const data = createGoogleData({
          // Bind this handle to the grant it was created for. A reconnect of
          // the same account retires it instead of lending it the new grant.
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
          // Linking another vault does not replace the grant or its shared cache.
          if (bySub.get(sub)?.session === accounts.sessionForSub(sub)) return
          // An old request can still finish after reconnecting the same account.
          // Retire its data handle and cache so it cannot return or persist stale rows.
          bySub.get(sub)?.data.forget()
          bySub.delete(sub)
          if (!/^[A-Za-z0-9_-]+$/.test(sub)) return
          // An expired grant can be reconnected to the same Google identity;
          // keep its durable annotations. Only deliberate account deletion
          // removes them (including an explicit removal after expiry).
          try {
            if (reason === 'removed') {
              const markers = markersBySub.get(sub) ?? createMailMarkerStore(userData, sub)
              markersBySub.delete(sub)
              await markers.purge()
            }
          } catch (error) {
            throw new Error(
              `Google account was removed, but personal mail markers could not be deleted: ${String(error)}`,
            )
          } finally {
            // Also erase accounts that never opened a data handle this process.
            const retired = openGoogleCache(join(userData, `google-cache-${sub}.db`))
            retired.retire()
          }
        } finally {
          // A dead grant can be discovered by this module's own queued refresh. Waiting
          // for another refresh from inside that token-expiry callback would queue it
          // behind the poll that is waiting for this callback and deadlock both.
          if (reason === 'expired') {
            void mailAttention
              .refresh({ drain: false })
              .catch((error) => console.warn(`[google mail attention] refresh: ${String(error)}`))
          } else {
            // Deliberate lifecycle changes still drain the retired account before the
            // settings action completes.
            await mailAttention.refresh()
          }
        }
      })
      return {
        accounts,
        dataForSession,
        mailAttention,
        mailInvitations: createMailInvitationSession(createMailInvitationStore(userData)),
      }
    })()
    owners.set(userData, ownerPromise)
    void ownerPromise.catch(() => owners.delete(userData))
  }

  return ownerPromise
}
