/**
 * Google's main side (docs/features/google.md): the connected accounts, each
 * account's cached data, and the `google.*` capabilities behind the views, a
 * vault app's reads and the agent's `holi google`. It seeds the send gate and
 * the gmail-calendar skill.
 *
 * The connection is a data connector, not identity: it is independent of the
 * GitHub session, and neither sign-out affects the other. Everything it keeps
 * lives in `userData`, per machine and per account, never in a vault, which is
 * a shared git repo.
 */
import { pluginSettingValue } from '@holi/shared'
import type { CalendarOverrides } from './calendar'
import type { GoogleData } from './data'
import { MAIL_ATTENTION_EVENT } from './mail-attention'
import { readVaultSettings, writePluginSettings, type MainPlugin } from '../../../main/plugin-api'
import { GOOGLE_INFO } from '../info'
import { disposeGoogleCapabilities, GOOGLE_NAMESPACES, googleCapabilities } from './capabilities'
import { googleSeed } from './seed'
import { createMeetingCreation } from './meeting-creation'
import { createPermissionReceipts } from './permission-receipts'
import { createLocalEventUploads } from './local-event-uploads'
import { startGoogleTriggers } from './triggers'

import { getGoogleOwner } from './owner'
import { startCalendarReminders } from './calendar-reminders'
import { createCalendarReminderReceipts } from './calendar-reminder-receipts'
import { migrateMailMarkers } from './markers'

export const googleMain: MainPlugin = {
  info: GOOGLE_INFO,
  seed: googleSeed,
  background: {
    why: 'Google Calendar reminders',
    async start(ctx) {
      const owner = await getGoogleOwner(ctx.userData)
      const { openGoogleExternal } = await import('./electron')
      const reminders = startCalendarReminders({
        ctx: {
          vaults: ctx.vaults,
          notify: (notice) => ctx.notify(notice),
          openExternal: openGoogleExternal,
        },
        accounts: owner.accounts,
        readSettings: async (root) => {
          const { pluginValues } = await readVaultSettings(root)
          return {
            calendars: pluginSettingValue(
              pluginValues,
              GOOGLE_INFO,
              'calendars',
            ) as CalendarOverrides,
          }
        },
        dataForSession: owner.dataForSession,
        receipts: createCalendarReminderReceipts(ctx.userData),
      })
      return () => reminders.close()
    },
  },
  async activate(ctx) {
    // The keychain and the system browser: Electron, loaded only when the
    // plugin starts (after `whenReady`), so the module stays importable under
    // plain Node in the tests.
    const ownerPromise = getGoogleOwner(ctx.userData)
    const { accounts, dataForSession, mailInvitations, mailAttention } = await ownerPromise
    for (const connection of accounts.list(ctx.remote)) {
      const legacy = accounts.legacyConnection(ctx.remote, connection.sub)
      if (legacy) await migrateMailMarkers(ctx.userData, legacy.accountSub, legacy.connectionId)
    }

    /**
     * Keep a removed account's cache off the disk. On `onChange` rather than
     * on the disconnect, because it also fires for a **dead grant**: a revoked
     * or expired connection is just as much "this mail is no longer yours to
     * hold" as a button press.
     */
    const dataFor = async (remote: string): Promise<GoogleData | null> => {
      const session = await accounts.sessionFor(remote)
      return session === null ? null : dataForSession(session)
    }
    // The vault's own Google settings, in its local plugins file: the agenda
    // view, an app, the agent and the triggers all read through them.
    const readSettings = async (root: string) => {
      const { pluginValues } = await readVaultSettings(root)
      return {
        calendars: pluginSettingValue(pluginValues, GOOGLE_INFO, 'calendars') as CalendarOverrides,
        mailNotifications:
          pluginSettingValue(pluginValues, GOOGLE_INFO, 'mailNotifications') === true,
        anonymizeMailNotifications:
          pluginSettingValue(pluginValues, GOOGLE_INFO, 'anonymizeMailNotifications') === true,
        imageSenders: pluginSettingValue(pluginValues, GOOGLE_INFO, 'imageSenders') as string[],
        imagesFromAllSenders:
          pluginSettingValue(pluginValues, GOOGLE_INFO, 'imagesFromAllSenders') === true,
      }
    }

    const attention = await mailAttention.subscribe({
      remote: ctx.remote,
      signal: ctx.activationSignal,
      notifications: async () => {
        const settings = await readSettings(ctx.root)
        return {
          enabled: settings.mailNotifications,
          anonymize: settings.anonymizeMailNotifications,
        }
      },
      changed: (snapshot) => ctx.emit(ctx.remote, MAIL_ATTENTION_EVENT, snapshot),
      notify: (notice) => ctx.notify(notice),
    })

    const { chooseLocalEventFile } = await import('./electron')
    const localEventUploads = createLocalEventUploads(
      ctx.userData,
      createPermissionReceipts(ctx.userData),
    )
    const capabilities = googleCapabilities({
      accounts,
      mailInvitations,
      meetings: createMeetingCreation({ userData: ctx.userData, accounts }),
      permissionReceipts: createPermissionReceipts(ctx.userData),
      localEventUploads,
      chooseLocalEventFile,
      getWindow: ctx.window,
      dataFor,
      dataForSession,
      mailAttention: attention,
      settings: {
        read: readSettings,
        write: async (root, values) => {
          const refused = await writePluginSettings(root, GOOGLE_INFO.id, values)
          if (refused.length > 0) console.warn(`[google] settings: ${refused.join('; ')}`)
        },
      },
    })
    ctx.register(GOOGLE_NAMESPACES, capabilities)

    // Mail and the agenda for schedules that run on them, polled only while
    // one listens.
    const stopTriggers = startGoogleTriggers(ctx, {
      bind: async (connectionId) => {
        const binding = await accounts.bindingFor(ctx.remote, connectionId)
        if (!binding) return null
        const data = dataForSession(binding.session)
        return { data, isCurrent: async () => binding.isCurrent() }
      },
      overrides: async () => (await readSettings(ctx.root)).calendars,
    })

    let stopped = false
    const onAbort = () => void stopTriggers()
    ctx.activationSignal.addEventListener('abort', onAbort, { once: true })
    return async () => {
      if (stopped) return
      stopped = true
      ctx.activationSignal.removeEventListener('abort', onAbort)
      await stopTriggers()
      disposeGoogleCapabilities(capabilities)
      await localEventUploads.dispose()
      await attention.stop()
    }
  },
}
