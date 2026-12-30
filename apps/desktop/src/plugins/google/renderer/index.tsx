import { Cable, CalendarDays, Mail } from 'lucide-react'
import { type TaskSource, PLUGINS_FILE, PLUGINS_LOCAL_FILE } from '@holi/shared'
import {
  activeRemoteRevisionValueAtom,
  activeRemoteAtom,
  type PluginStore,
  openTabAtom,
  type RendererPlugin,
  type SidebarApp,
} from '@/plugin-api'
import { GOOGLE_INFO } from '../info'
import {
  MAIL_ATTENTION_EVENT,
  OPEN_CALENDAR_EVENT,
  OPEN_MAIL_EVENT,
  type OpenCalendarEventRequest,
  type OpenMailEventRequest,
} from '../shared/types'
import {
  calendarServiceAccountAtom,
  mailServiceAccountAtom,
  googleConnectedAtom,
  selectedGoogleAccountIdAtom,
} from './account'
import { ConnectionsSection } from './connections-section'
import { mailLabelsChanged } from './use-mail-labels'
import {
  announceHeldScheduled,
  scheduledSendNotice,
  scheduledSendsChanged,
  heldMailAtom,
  mailVisibleAtom,
} from './mail/use-scheduled-sends'
import { SCHEDULED_SEND_NOTICE_EVENT, SCHEDULED_SENDS_EVENT } from '../shared/scheduled-send'
import { CalendarView } from './calendar/calendar-view'
import { CalendarSettingsSection } from './calendar/calendar-settings-section'
import { MailShell } from './mail/mail-shell'
import { mailAttentionChanged, mailUnreadAtom, startMailAttention } from './mail-attention-state'
import { taskThreadAtom, requestMailNavigationAtom } from './mail-navigation'
import {
  requestCalendarNavigationAtom,
  openCalendarEventAtom,
  isOpenCalendarEventRequest,
} from './calendar-navigation'

let contactsLookup:
  | ((query: string, signal?: AbortSignal) => Promise<{ address: string; name?: string }[]>)
  | null
  | undefined

export function lookupGoogleContacts() {
  return contactsLookup
}

export const googleRenderer: RendererPlugin & {
  recovery: typeof heldMailAtom
  navigateSource: (
    store: PluginStore,
    source: TaskSource,
    current: () => boolean,
  ) => Promise<boolean>
  serviceAccount: typeof selectedGoogleAccountIdAtom
  serviceAccounts: Record<'mail' | 'calendar', typeof mailServiceAccountAtom>
  prepareService: (
    store: PluginStore,
    kind: 'mail' | 'calendar',
    account: string | null,
    current: () => boolean,
  ) => Promise<boolean>
  setContacts: (
    store: PluginStore,
    lookup:
      | ((query: string, signal?: AbortSignal) => Promise<{ address: string; name?: string }[]>)
      | null
      | undefined,
  ) => void
  sidebarApps: readonly SidebarApp[]
} = {
  info: GOOGLE_INFO,
  serviceAccount: selectedGoogleAccountIdAtom,
  serviceAccounts: { mail: mailServiceAccountAtom, calendar: calendarServiceAccountAtom },
  async prepareService(store, kind, account, current) {
    const remote = store.get(activeRemoteAtom)
    const revision = store.get(activeRemoteRevisionValueAtom)
    const request = {
      account,
      isCurrent: () =>
        current() &&
        store.get(activeRemoteAtom) === remote &&
        store.get(activeRemoteRevisionValueAtom) === revision,
    }
    return store.set(kind === 'mail' ? mailServiceAccountAtom : calendarServiceAccountAtom, request)
  },
  setContacts(_store, lookup) {
    contactsLookup = lookup
  },
  recovery: heldMailAtom,
  async navigateSource(store, source, current) {
    const remote = source.vault
    const remoteRevision = store.get(activeRemoteRevisionValueAtom)
    const isCurrent = () =>
      current() &&
      store.get(activeRemoteAtom) === remote &&
      store.get(activeRemoteRevisionValueAtom) === remoteRevision
    if (!isCurrent() || source.provider !== GOOGLE_INFO.id) return false
    const kind = source.kind === 'mail-thread' ? 'mail' : 'calendar'
    const serviceAccount = kind === 'mail' ? mailServiceAccountAtom : calendarServiceAccountAtom
    if (
      store.get(serviceAccount) !== source.account &&
      !(await googleRenderer.prepareService(store, kind, source.account, isCurrent))
    )
      return false
    if (!isCurrent()) return false
    if (source.kind === 'mail-thread')
      store.set(taskThreadAtom, {
        remote,
        account: source.account,
        id: source.id,
        revision: remoteRevision,
      })
    else
      store.set(requestCalendarNavigationAtom, {
        remote,
        remoteRevision,
        expectedAccountSub: source.account,
        expectedBindingRevision: undefined,
        eventId: source.id,
        calendarId: source.calendarId,
        start: source.start,
        allDay: source.allDay,
      })
    return true
  },
  events: {
    'mail-labels-changed': mailLabelsChanged,
    [MAIL_ATTENTION_EVENT]: mailAttentionChanged,
    [SCHEDULED_SENDS_EVENT]: scheduledSendsChanged,
    [SCHEDULED_SEND_NOTICE_EVENT]: scheduledSendNotice,
    [OPEN_MAIL_EVENT]: ({ remote, payload }, store) => {
      if (
        typeof payload !== 'object' ||
        payload === null ||
        (payload as { mailbox?: unknown }).mailbox !== 'inbox'
      )
        return
      const request = payload as Partial<OpenMailEventRequest>
      if (
        request.mailbox !== 'inbox' ||
        typeof request.expectedAccountSub !== 'string' ||
        typeof request.expectedBindingRevision !== 'string' ||
        request.expectedBindingRevision.length === 0
      )
        return
      store.set(requestMailNavigationAtom, {
        remote,
        mailbox: 'inbox',
        expectedAccountSub: request.expectedAccountSub,
        expectedBindingRevision: request.expectedBindingRevision,
      })
      store.set(openTabAtom, { kind: 'app', id: 'mail' })
    },
    [OPEN_CALENDAR_EVENT]: ({ remote, payload }, store) => {
      if (!isOpenCalendarEventRequest(payload)) return
      const request: OpenCalendarEventRequest = payload
      store.set(openCalendarEventAtom, { ...request, remote })
    },
  },
  vault: (remote, store) => {
    announceHeldScheduled(remote, store)
    return startMailAttention(remote, store)
  },
  sidebarApps: [
    {
      id: 'mail',
      label: 'Mail',
      icon: Mail,
      order: 10,
      render: MailShell,
      keepMounted: true,
      visible: mailVisibleAtom,
      unreadAtom: mailUnreadAtom,
      sidebar: 'own',
      shortcut: '⇧⌘M',
    },
    {
      id: 'calendar',
      label: 'Calendar',
      icon: CalendarDays,
      order: 20,
      render: CalendarView,
      keepMounted: true,
      visible: googleConnectedAtom,
      sidebar: 'own',
      shortcut: '⇧⌘C',
    },
  ],
  settingsSections: [
    {
      id: 'connections',
      within: 'connections',
      label: 'Connections',
      icon: Cable,
      description: 'The accounts this vault reads mail and calendar from.',
      headings: [],
      files: [],
      Component: ConnectionsSection,
    },
    {
      id: 'google-calendar',
      label: 'Calendar',
      icon: CalendarDays,
      description: 'How the Calendar writes times and weeks, for everyone in this vault.',
      headings: [],
      files: [PLUGINS_FILE, PLUGINS_LOCAL_FILE],
      Component: CalendarSettingsSection,
    },
  ],
}
