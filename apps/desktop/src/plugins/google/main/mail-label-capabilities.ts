import {
  cap,
  CapabilityError,
  paramsObject,
  type CapabilityContext,
} from '../../../main/plugin-api'
import { isMailLabelId, type MailLabelId } from '../shared/mail-labels'
import type { GoogleAccountsManager } from './accounts'
import { GoogleApi } from './api'
import { fetchThreadMetadata, summarizeThreadMetadata } from './gmail'
import { listMailLabelThreads, type MailLabelListFilter } from './mail-label-list'
import { isGmailMessageId } from './gmail-thread'

export type MailLabelCoordinator = ReturnType<typeof import('./mail-labels').createMailLabels>

type MailLabelThreadsParams = MailLabelListFilter & {
  expectedAccountSub: string
  label: MailLabelId
  pageToken?: string
  limit?: number
}
type MailLabelPreferencesParams = {
  expectedAccountSub: string
  preferences: { enabled: MailLabelId[]; automatic: boolean }
  expectedRevision: number
  expectedProvider?: string | null
}

const bad = (message: string): never => {
  throw new CapabilityError('BAD_REQUEST', message)
}
const threadId = (value: unknown): string =>
  isGmailMessageId(value) ? value : bad('Invalid Gmail thread id')
const revision = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : bad('Invalid revision')
const label = (value: unknown): MailLabelId =>
  isMailLabelId(value) ? value : bad('Invalid mail label')
const boolean = (value: unknown): boolean =>
  typeof value === 'boolean' ? value : bad('Expected boolean')
const provider = (value: unknown): string | null | undefined => {
  if (value === undefined || value === null) return value
  if (typeof value !== 'string' || value.length === 0 || value.length > 256)
    return bad('Invalid provider')
  return value
}
const object = (raw: unknown, keys: string[]) => {
  const p = paramsObject(raw)
  if (Object.keys(p).some((key) => !keys.includes(key))) bad('Unexpected mail label parameter')
  return p
}
const account = (p: Record<string, unknown>): string => {
  if (
    typeof p.expectedAccountSub !== 'string' ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(p.expectedAccountSub)
  )
    return bad('expectedAccountSub is required')
  return p.expectedAccountSub
}
const accountParams = (raw: unknown) => ({
  expectedAccountSub: account(object(raw, ['expectedAccountSub'])),
})

export function createMailLabelCapabilities(dependencies: {
  coordinator?: MailLabelCoordinator
  accounts: GoogleAccountsManager
  currentMailLabelProvider?(): Promise<string>
  isDisposed(): boolean
}) {
  const bound = async (ctx: CapabilityContext, expectedAccountSub: string) => {
    ctx.assertCurrent?.()
    if (dependencies.isDisposed()) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
    const binding = await dependencies.accounts.bindingFor(ctx.remote, expectedAccountSub)
    const assertCurrent = () => {
      ctx.assertCurrent?.()
      if (dependencies.isDisposed())
        throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (!binding || binding.session.accountSub !== expectedAccountSub || !binding.isCurrent())
        throw new CapabilityError('FORBIDDEN', 'Google account changed; reload mail labels')
    }
    assertCurrent()
    const coordinator = dependencies.coordinator
    if (!coordinator) throw new CapabilityError('UNAVAILABLE', 'Mail labels are unavailable')
    const api = new GoogleApi({
      accessToken: () => binding!.session.getAccessToken(),
      assertRequest: assertCurrent,
    })
    return {
      coordinator,
      connectionId: expectedAccountSub,
      bindingRevision: binding!.revision,
      assertCurrent,
      api,
    }
  }
  return {
    'google.mailLabels': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = object(raw, ['expectedAccountSub', 'ids'])
        if (!Array.isArray(p.ids) || p.ids.length > 200) bad('Invalid mail thread ids')
        return { expectedAccountSub: account(p), ids: (p.ids as unknown[]).map(threadId) }
      },
      run: async (ctx, p) => {
        const b = await bound(ctx, p.expectedAccountSub)
        const entries = await Promise.all(
          p.ids.map(async (id) => [id, await b.coordinator.read(b.connectionId, id)] as const),
        )
        b.assertCurrent()
        return Object.fromEntries(entries)
      },
    }),
    'google.changeMailLabel': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = object(raw, [
          'expectedAccountSub',
          'threadId',
          'label',
          'present',
          'expectedRevision',
        ])
        return {
          expectedAccountSub: account(p),
          threadId: threadId(p.threadId),
          label: label(p.label),
          present: boolean(p.present),
          expectedRevision: revision(p.expectedRevision),
        }
      },
      run: async (ctx, p) => {
        const b = await bound(ctx, p.expectedAccountSub)
        const rows = await fetchThreadMetadata(b.api, [p.threadId], new Set([p.threadId]), {
          failOnTransient: true,
        })
        b.assertCurrent()
        if (rows[0]?.kind !== 'readable')
          throw new CapabilityError('UNAVAILABLE', 'Could not read the Gmail thread')
        const [summary] = await summarizeThreadMetadata(b.api, rows, undefined, { basic: true })
        b.assertCurrent()
        if (!summary) throw new CapabilityError('UNAVAILABLE', 'Could not read the Gmail thread')
        const result = await b.coordinator.change(
          b.connectionId,
          p.threadId,
          p.label,
          p.present,
          p.expectedRevision,
          { subject: summary.subject, webUrl: summary.webUrl },
          b.assertCurrent,
        )
        b.assertCurrent()
        return result
      },
    }),
    'google.mailLabelPreferences': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, p) => {
        const b = await bound(ctx, p.expectedAccountSub)
        const preferences = await b.coordinator.preferences(b.connectionId)
        b.assertCurrent()
        const currentProvider = await dependencies.currentMailLabelProvider?.()
        b.assertCurrent()
        return { ...preferences, ...(currentProvider ? { currentProvider } : {}) }
      },
    }),
    'google.setMailLabelPreferences': cap({
      doors: ['ui'],
      params: (raw): MailLabelPreferencesParams => {
        const p = object(raw, [
          'expectedAccountSub',
          'preferences',
          'expectedRevision',
          'expectedProvider',
        ])
        const preferences = object(p.preferences, ['enabled', 'automatic'])
        if (!Array.isArray(preferences.enabled) || preferences.enabled.length > 6)
          bad('Invalid enabled labels')
        const enabled = (preferences.enabled as unknown[]).map(label)
        if (new Set(enabled).size !== enabled.length) bad('Duplicate enabled labels')
        return {
          expectedAccountSub: account(p),
          preferences: { enabled, automatic: boolean(preferences.automatic) },
          expectedRevision: revision(p.expectedRevision),
          expectedProvider: provider(p.expectedProvider),
        }
      },
      run: async (ctx, p) => {
        const b = await bound(ctx, p.expectedAccountSub)
        let currentProvider: string | undefined
        let approvedProvider: string | null = null
        if (p.preferences.automatic) {
          const previous = await b.coordinator.preferences(b.connectionId)
          b.assertCurrent()
          currentProvider = await dependencies.currentMailLabelProvider?.()
          b.assertCurrent()
          if (p.expectedProvider !== undefined) {
            if (!currentProvider || currentProvider !== p.expectedProvider)
              throw new CapabilityError(
                'CONFLICT',
                'Agent provider changed; review mail label preferences',
              )
            approvedProvider = currentProvider
          } else {
            if (!previous.automatic || !previous.approvedProvider)
              throw new CapabilityError(
                'CONFLICT',
                'Approve an agent provider to enable classification',
              )
            approvedProvider = previous.approvedProvider
          }
        }
        b.assertCurrent()
        const result = await b.coordinator.setPreferences(
          b.connectionId,
          { ...p.preferences, approvedProvider },
          p.expectedRevision,
          approvedProvider ?? '',
          b.assertCurrent,
        )
        b.assertCurrent()
        return { ...result, ...(currentProvider ? { currentProvider } : {}) }
      },
    }),
    'google.mailLabelThreads': cap({
      doors: ['ui'],
      params: (raw): MailLabelThreadsParams => {
        const p = object(raw, [
          'expectedAccountSub',
          'label',
          'mailbox',
          'unread',
          'starred',
          'pageToken',
          'limit',
        ])
        if (!['inbox', 'sent', 'all'].includes(p.mailbox as string)) bad('Invalid mailbox')
        if (
          p.pageToken !== undefined &&
          (typeof p.pageToken !== 'string' || p.pageToken.length > 100)
        )
          bad('Invalid page token')
        if (
          p.limit !== undefined &&
          (typeof p.limit !== 'number' ||
            !Number.isInteger(p.limit) ||
            p.limit < 1 ||
            p.limit > 100)
        )
          bad('Invalid page limit')
        return {
          expectedAccountSub: account(p),
          label: label(p.label),
          mailbox: p.mailbox as MailLabelListFilter['mailbox'],
          unread: p.unread === undefined ? undefined : boolean(p.unread),
          starred: p.starred === undefined ? undefined : boolean(p.starred),
          pageToken: p.pageToken as string | undefined,
          limit: p.limit as number | undefined,
        }
      },
      run: async (ctx, p) => {
        const b = await bound(ctx, p.expectedAccountSub)
        const candidates = await b.coordinator.list(b.connectionId, p.label)
        b.assertCurrent()
        return listMailLabelThreads({
          ...b,
          candidates,
          label: p.label,
          filter: p,
          pageToken: p.pageToken,
          limit: p.limit,
        })
      },
    }),
  }
}
