import { pluginSettingValue } from '@holi/shared'
import type { CalendarOverrides } from './calendar'
import type { GoogleData } from './data'
import { MAIL_ATTENTION_EVENT } from './mail-attention'
import {
  readVaultSettings,
  startMachineClock,
  writePluginSettings,
  sendQuestion,
  type MainPlugin,
} from '../../../main/plugin-api'
import { GOOGLE_INFO } from '../info'
import { disposeGoogleCapabilities, GOOGLE_NAMESPACES, googleCapabilities } from './capabilities'
import { googleSeed } from './seed'
import { createMeetingCreation } from './meeting-creation'
import { createPermissionReceipts } from './permission-receipts'
import { createLocalEventUploads } from './local-event-uploads'
import { startGoogleTriggers } from './triggers'
import { accountApi } from './account-api'
import { registerGoogleProviders } from './provider-registration'

import { getGoogleOwner } from './owner'
import { startCalendarReminders } from './calendar-reminders'
import { createCalendarReminderReceipts } from './calendar-reminder-receipts'
import { migrateMailMarkers } from './markers'
import { startMailLabelTasks } from './mail-label-tasks'
import { startMailLabelClassifier } from './mail-label-classifier'
import {
  SCHEDULED_SEND_NOTICE_EVENT,
  SCHEDULED_SENDS_EVENT,
  type ScheduledSendNotice,
} from '../shared/scheduled-send'

/** @public */
export const SCHEDULED_SEND_TICK_MS = 20_000

export const googleMain: MainPlugin = {
  info: GOOGLE_INFO,
  seed: googleSeed,
  background: {
    async start(ctx) {
      const owner = await getGoogleOwner(ctx.userData, ctx.credentials)
      const reminders = startCalendarReminders({
        ctx: {
          vaults: ctx.vaults,
          notify: (notice) => ctx.notify(notice),
          navigate: ctx.navigate,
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
    const ownerPromise = getGoogleOwner(ctx.userData, ctx.credentials)
    const owner = await ownerPromise
    const { accounts, dataForSession, mailInvitations, mailAttention, mailLabels, scheduledSends } =
      owner
    owner.setExecutionGuard(ctx.remote, {
      bindingId: async (account) => {
        const binding = (await ctx.providerBindings()).find(
          (item) => item.kind === 'mail' && item.account === account,
        )
        return binding?.bindingId ?? null
      },
      assert: async (account, expectedBindingId) => {
        const bindings = await ctx.providerBindings()
        const binding = bindings.find((item) => item.kind === 'mail' && item.account === account)
        if (!binding || (expectedBindingId && binding.bindingId !== expectedBindingId))
          throw new Error('The approved mail account binding is no longer active.')
        await ctx.assertProviderExecution('mail', account, binding.bindingId)
      },
    })
    ctx.guardQuit(async () => {
      try {
        const pending = (await scheduledSends.list(ctx.remote)).filter(
          (send) => send.state === 'scheduled',
        )
        if (ctx.activationSignal.aborted || pending.length === 0) return null
        const next = pending[0]!
        const date = new Intl.DateTimeFormat(undefined, {
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(next.sendAt)
        return {
          message: `You have ${pending.length} scheduled email${pending.length === 1 ? '' : 's'}.`,
          detail: `Next send: ${date}. Holi must be open on this computer to send mail. If you quit, any emails due while Holi is closed will wait for your review.`,
        }
      } catch {
        if (ctx.activationSignal.aborted) return null
        return {
          message: 'Holi could not read scheduled emails.',
          detail: 'Scheduled emails won’t be sent while Holi is closed.',
        }
      }
    })
    await owner.recoverMissed(ctx.remote)
    for (const connection of accounts.list(ctx.remote)) {
      const legacy = accounts.legacyConnection(ctx.remote, connection.sub)
      if (legacy) await migrateMailMarkers(ctx.userData, legacy.accountSub, legacy.connectionId)
    }

    const dataFor = async (remote: string): Promise<GoogleData | null> => {
      const session = await accounts.sessionFor(remote)
      return session === null ? null : dataForSession(session)
    }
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

    const { chooseLocalEventFile, chooseLocalMailFiles } = await import('./electron')
    const localEventUploads = createLocalEventUploads(
      ctx.userData,
      createPermissionReceipts(ctx.userData),
    )
    const sendingNow = new Set<Promise<unknown>>()
    const sendNow: typeof scheduledSends.sendNow = (remote, id) => {
      const sending = scheduledSends.sendNow(remote, id, ctx.activationSignal)
      const settled: Promise<unknown> = Promise.allSettled([sending]).then(() =>
        sendingNow.delete(settled),
      )
      sendingNow.add(settled)
      return sending
    }
    const capabilities = googleCapabilities({
      accounts,
      mailLabels,
      mailInvitations,
      meetings: createMeetingCreation({ userData: ctx.userData, accounts }),
      permissionReceipts: createPermissionReceipts(ctx.userData),
      localEventUploads,
      chooseLocalEventFile,
      chooseLocalMailFiles,
      presentationLease: ctx.presentationLease,
      getWindow: ctx.window,
      dataFor,
      dataForSession,
      scheduledSends: { ...scheduledSends, sendNow },
      sendQuestion: sendQuestion(ctx.call),
      prepareOutgoing: async (kind, account) => {
        const binding = (await ctx.providerBindings()).find(
          (item) => item.kind === kind && item.account === account,
        )
        if (!binding) throw new Error('This Google service is no longer connected.')
        return () => ctx.assertProviderExecution(kind, account, binding.bindingId)
      },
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
    const stopProviders = await registerGoogleProviders(ctx, accounts, scheduledSends)

    const stopTriggers = startGoogleTriggers(ctx, {
      bind: async (connectionId, kind) => {
        const service = (await ctx.providerBindings()).find(
          (item) => item.kind === kind && item.account === connectionId,
        )
        if (!service) return null
        const binding = await accounts.bindingFor(ctx.remote, connectionId)
        if (!binding || binding.session.accountSub === null) return null
        const session = binding.session
        const data = dataForSession(session)
        return {
          data,
          api: accountApi(binding.session.accountSub, (sub) =>
            accounts.sessionForSub(sub) === session ? session : null,
          )(ctx.activationSignal),
          bindingId: service.bindingId,
          isCurrent: async () => {
            try {
              await ctx.assertProviderExecution(kind, connectionId, service.bindingId)
              return binding.isCurrent()
            } catch {
              return false
            }
          },
        }
      },
      overrides: async () => (await readSettings(ctx.root)).calendars,
      log: (message) => ctx.log('error', message),
    })

    const unsubscribeScheduled = scheduledSends.onChange((remote) => {
      if (remote === ctx.remote && !ctx.activationSignal.aborted)
        ctx.emit(ctx.remote, SCHEDULED_SENDS_EVENT, {})
    })
    const unsubscribeHeld = scheduledSends.onHeld((remote) => {
      if (remote !== ctx.remote || ctx.activationSignal.aborted) return
      const notice: ScheduledSendNotice = { kind: 'held' }
      ctx.emit(ctx.remote, SCHEDULED_SEND_NOTICE_EVENT, notice)
      ctx.notify({
        title: 'A scheduled email was not sent',
        body: 'Open Mail to send, reschedule or remove.',
      })
    })
    const unsubscribeLost = scheduledSends.onLost(() => {
      if (ctx.activationSignal.aborted) return
      const notice: ScheduledSendNotice = { kind: 'lost' }
      ctx.emit(ctx.remote, SCHEDULED_SEND_NOTICE_EVENT, notice)
      ctx.notify({
        title: 'Scheduled emails were lost',
        body: 'Holi could not read its list of scheduled emails. Nothing was sent, and the drafts are still in Gmail Drafts. Schedule them again in Mail.',
      })
    })
    const stopPowerResume = owner.onPowerResume(ctx.remote)
    const scheduledClock = startMachineClock({
      everyMs: SCHEDULED_SEND_TICK_MS,
      check: () =>
        scheduledSends
          .runDue(ctx.remote, ctx.activationSignal)
          .catch((error) => console.warn(`[google scheduled send] ${String(error)}`)),
    })
    const stopScheduled = () => {
      void scheduledClock.stop()
      unsubscribeScheduled()
      unsubscribeHeld()
      unsubscribeLost()
      stopPowerResume()
    }

    let stopped = false
    const unsubscribeLabels = mailLabels.subscribe(() => {
      if (stopped || ctx.activationSignal.aborted) return
      for (const { sub } of accounts.list(ctx.remote))
        ctx.emit(ctx.remote, 'mail-labels-changed', { expectedAccountSub: sub })
    })
    const labelsController = new AbortController()
    const labelsCtx = {
      ...ctx,
      activationSignal: AbortSignal.any([ctx.activationSignal, labelsController.signal]),
    }
    const projection = startMailLabelTasks({ ctx: labelsCtx, accounts, labels: mailLabels })
    const classifierStop = startMailLabelClassifier({
      ctx: labelsCtx,
      accounts,
      labels: mailLabels,
    })
    const stopLabels = () => {
      labelsController.abort(new Error('Mail labels stopped'))
      unsubscribeLabels()
      const projectionStopped = projection.stop()
      return Promise.all([projectionStopped, classifierStop.then((stop) => stop())])
    }
    const onAbort = () => {
      stopScheduled()
      void stopTriggers()
      void stopLabels()
    }
    ctx.activationSignal.addEventListener('abort', onAbort, { once: true })
    if (ctx.activationSignal.aborted) onAbort()
    return async () => {
      if (stopped) return
      stopped = true
      ctx.activationSignal.removeEventListener('abort', onAbort)
      disposeGoogleCapabilities(capabilities)
      owner.setExecutionGuard(ctx.remote, null)
      stopScheduled()
      await Promise.all([
        stopTriggers(),
        stopLabels(),
        stopProviders(),
        scheduledClock.stop(),
        ...sendingNow,
      ])
      await localEventUploads.dispose()
      await attention.stop()
    }
  },
}
