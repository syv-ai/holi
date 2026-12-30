import { atom, useAtomValue, useSetAtom, type Atom } from 'jotai'
import { CalendarDays, CheckIcon, Mail, Users, ContactRound } from 'lucide-react'
import type {
  TaskSource,
  ProviderOperationError,
  ProviderService,
  ProviderServiceKind,
} from '@holi/shared'
import { IconButton } from '@/composites/icon-button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu'
import {
  activeRemoteAtom,
  enabledPluginsAtom,
  toast,
  openTabAtom,
  tasksAtom,
  type RendererPlugin,
  type PluginStore,
  type SidebarApp,
} from '@/plugin-api'
import { COMMUNICATIONS_INFO } from '../info'
import { AccountSettings } from './account-settings'
import { communications, contactSuggestions } from './service-cap'
import { CalendarView } from './calendar-view'
import { MailView } from './mail-view'
import { RecoveryNotice } from './recovery-notice'

type Services = Awaited<ReturnType<typeof communications.list>>
type Extension = {
  provider: string
  apps: readonly SidebarApp[]
  account: Atom<string | null | undefined>
  serviceAccounts: Record<Kind, Atom<string | null | undefined>>
  prepareService: (
    store: PluginStore,
    kind: Kind,
    account: string | null,
    current: () => boolean,
  ) => Promise<boolean>
  watchNavigation: (
    store: PluginStore,
    route: (kind: Kind, account: string, current: () => boolean) => void,
  ) => () => void
  setContacts: (
    store: PluginStore,
    kind: Kind,
    lookup:
      | ((query: string, signal?: AbortSignal) => Promise<{ address: string; name?: string }[]>)
      | null
      | undefined,
  ) => void
  recovery: Atom<boolean>
  navigateSource: (
    store: PluginStore,
    source: TaskSource,
    current: () => boolean,
  ) => Promise<boolean>
}
type Kind = 'mail' | 'calendar'
const kindOf = (source: TaskSource) => (source.kind === 'mail-thread' ? 'mail' : 'calendar')
function matches(service: Services[number], source: TaskSource) {
  return (
    service.kind === kindOf(source) &&
    service.provider === source.provider &&
    service.account === source.account
  )
}

type Saved = Awaited<ReturnType<typeof communications.selections>>
type Service = Services[number]
type Selection = NonNullable<Saved['mail']>
function identity({ provider, account, bindingId }: Service): Selection {
  return { provider, account, ...(bindingId ? { bindingId } : {}) }
}
function same(item: Service, target: Selection | null | undefined) {
  return (
    item.provider === target?.provider &&
    item.account === target.account &&
    item.bindingId === target.bindingId
  )
}
function usable(item: Service) {
  return item.kind === 'mail'
    ? item.operations.includes('threads') && item.operations.includes('messages')
    : item.kind === 'calendar'
      ? item.operations.includes('events') && item.operations.includes('calendars')
      : item.operations.includes('suggestions') ||
        (item.operations.includes('addressBooks') && item.operations.includes('contacts'))
}
export function communicationsRenderer(extensions: readonly Extension[]) {
  const services = atom<Services>([])
  const saved = atom<Saved>({})
  const availability = atom<Partial<Record<ProviderServiceKind, ProviderOperationError>>>({})
  const busy = atom(false)
  const dirty = { mail: atom(false), calendar: atom(false) }
  type Route = { target: Selection; source?: TaskSource; request: number }
  const routes = atom<Partial<Record<Kind, Route>>>({})
  const active = atom<ReturnType<typeof session> | null>(null)
  const recovery = atom((get) =>
    extensions
      .find((e) => get(enabledPluginsAtom).has(e.provider) && get(e.recovery))
      ?.apps.find((a) => a.id === 'mail'),
  )
  function session(remote: string, store: PluginStore) {
    let live = true,
      request = 0
    let queue = Promise.resolve()
    function run(action: () => Promise<void>) {
      queue = queue.then(async () => {
        if (!live) return
        store.set(busy, true)
        try {
          await action()
        } catch {
          if (live) toast.error('Could not update service accounts.')
        } finally {
          if (live) store.set(busy, false)
        }
      })
    }
    const subscriptions = new Map<Extension, () => void>()
    function updateContacts(items: Services, choices: Saved) {
      for (const extension of extensions)
        for (const kind of ['mail', 'calendar'] as const) {
          const account = store.get(extension.serviceAccounts[kind])
          const service = items.find(
            (s): s is ProviderService<'contacts'> =>
              s.kind === 'contacts' &&
              (choices.contacts === undefined
                ? s.provider === extension.provider && s.account === account
                : same(s, choices.contacts)),
          )
          extension.setContacts(
            store,
            kind,
            service ? (query, signal) => contactSuggestions(remote, service, query, signal) : null,
          )
        }
    }
    async function prepare(kind: Kind, service: Service | null, current: () => boolean) {
      for (const extension of extensions) {
        const next = service?.provider === extension.provider ? service.account : null
        if (
          next === null &&
          !subscriptions.has(extension) &&
          store.get(extension.serviceAccounts[kind]) === undefined
        )
          continue
        if (store.get(extension.serviceAccounts[kind]) === next) continue
        if (!current() || !(await extension.prepareService(store, kind, next, current)))
          return false
      }
      return current()
    }
    function refresh() {
      run(async () => {
        const [list, choices, unavailable] = await Promise.all([
          communications.list(remote),
          communications.selections(remote),
          communications.availability(remote),
        ])
        if (!live) return
        const items = list.filter(usable)
        for (const extension of extensions) {
          if (items.some((s) => s.provider === extension.provider)) {
            if (!subscriptions.has(extension))
              subscriptions.set(
                extension,
                store.sub(extension.account, () => {
                  if (live && store.get(extension.account)) refresh()
                }),
              )
          } else {
            subscriptions.get(extension)?.()
            subscriptions.delete(extension)
          }
        }
        for (const kind of ['mail', 'calendar'] as const) {
          const options = items.filter((s) => s.kind === kind)
          if (choices[kind] === undefined) {
            const candidate = options.find((s) =>
              extensions.some(
                (e) => e.provider === s.provider && store.get(e.account) === s.account,
              ),
            )
            if (candidate) {
              const result = await communications.select(remote, {
                kind,
                selection: identity(candidate),
              })
              if (!live) return
              choices[kind] = result[kind]
            }
          }
          const target = store.get(routes)[kind]?.target ?? choices[kind]
          const service = options.find((s) => same(s, target))
          if (!(await prepare(kind, service ?? null, () => live)) && live)
            toast.error('Could not open this account.')
          if (!live) return
        }
        updateContacts(items, choices)
        store.set(saved, choices)
        store.set(services, items)
        store.set(availability, unavailable)
      })
    }
    function choose(kind: ProviderServiceKind, service: Service | null, source?: TaskSource) {
      run(async () => {
        if (service && !store.get(services).some((s) => s.kind === kind && same(s, service))) return
        const current = () => live && (kind === 'contacts' || !store.get(dirty[kind]))
        if (!current()) {
          toast.error('Finish the open edit before switching accounts.')
          return
        }
        if (kind !== 'contacts' && !(await prepare(kind, service, current))) {
          if (live) toast.error('Could not switch accounts.')
          return
        }
        if (!current()) return
        if (source && service && kind !== 'contacts') {
          const extension = extensions.find((e) => e.provider === service.provider)
          if (extension && !(await extension.navigateSource(store, source, current))) return
          if (!current()) return
          store.set(routes, (old) => ({
            ...old,
            [kind]: { target: identity(service), source, request: ++request },
          }))
          updateContacts(store.get(services), store.get(saved))
          store.set(openTabAtom, { kind: 'app', id: kind })
          return
        }
        try {
          const next = await communications.select(remote, {
            kind,
            selection: service ? identity(service) : null,
          })
          if (!current()) {
            if (live) toast.error('Finish the open edit before switching accounts.')
            return
          }
          updateContacts(store.get(services), next)
          store.set(saved, next)
          store.set(availability, (old) => ({ ...old, [kind]: undefined }))
          if (kind !== 'contacts') store.set(routes, (old) => ({ ...old, [kind]: undefined }))
        } catch (error) {
          refresh()
          throw error
        }
      })
    }
    const watchers = extensions.map((extension) =>
      extension.watchNavigation(store, (kind, account, current) =>
        run(async () => {
          const valid = () => live && current() && !store.get(dirty[kind])
          const service = store
            .get(services)
            .find(
              (s) => s.kind === kind && s.provider === extension.provider && s.account === account,
            )
          if (!service || !valid() || !(await prepare(kind, service, valid)) || !valid()) return
          store.set(routes, (old) => ({
            ...old,
            [kind]: { target: identity(service), request: ++request },
          }))
          updateContacts(store.get(services), store.get(saved))
          store.set(openTabAtom, { kind: 'app', id: kind })
        }),
      ),
    )
    return {
      remote,
      refresh,
      choose,
      stop: () => {
        live = false
        for (const stop of [...subscriptions.values(), ...watchers]) stop()
      },
    }
  }
  function vault(remote: string, store: PluginStore) {
    const controller = session(remote, store)
    store.set(active, controller)
    controller.refresh()
    return () => {
      controller.stop()
      if (store.get(active) !== controller) return
      store.set(active, null)
      store.set(services, [])
      store.set(saved, {})
      store.set(availability, {})
      store.set(routes, {})
      store.set(busy, false)
      store.set(dirty.mail, false)
      store.set(dirty.calendar, false)
    }
  }
  function Settings({ remote }: { remote: string }) {
    const controller = useAtomValue(active)
    const items = useAtomValue(services)
    const selections = useAtomValue(saved)
    const unavailable = useAtomValue(availability)
    const pending = useAtomValue(busy)
    return controller?.remote === remote ? (
      <AccountSettings
        services={items}
        selections={selections}
        availability={unavailable}
        busy={pending}
        choose={controller.choose}
        retry={controller.refresh}
      />
    ) : (
      <></>
    )
  }
  function TaskAction({
    path,
    afterClose,
  }: {
    path: string
    afterClose: (action: () => void) => void
  }) {
    const source = useAtomValue(tasksAtom).get(path)?.source
    const controller = useAtomValue(active)
    const items = useAtomValue(services)
    if (!source || source.vault !== controller?.remote) return null
    const service = items.find((item) => matches(item, source))
    return service ? (
      <DropdownMenuItem
        onSelect={() => afterClose(() => controller.choose(kindOf(source), service, source))}
      >
        Open source
      </DropdownMenuItem>
    ) : null
  }
  function app(kind: Kind): SidebarApp {
    const mail = kind === 'mail'
    const binding = atom((get) => {
      const route = get(routes)[kind]
      const target = route?.target ?? get(saved)[kind]
      const service = get(services).find((item) => item.kind === kind && same(item, target))
      if (!service || service.kind === 'contacts') return null
      const extension = extensions.find((e) => e.provider === service.provider)
      if (extension && get(extension.serviceAccounts[kind]) !== service.account) return null
      const rich = extension?.apps.find((a) => a.id === kind)
      return { service, rich, route }
    })
    function View(props: { visible?: boolean; focused?: boolean }) {
      const remote = useAtomValue(activeRemoteAtom)
      const controller = useAtomValue(active)
      const value = useAtomValue(binding)
      const onDirtyChange = useSetAtom(dirty[kind])
      const items = useAtomValue(services)
      const selections = useAtomValue(saved)
      const pending = useAtomValue(busy)
      const held = useAtomValue(recovery)
      const unavailable = useAtomValue(availability)[kind]
      if (!remote || controller?.remote !== remote) return null
      const options = items.filter((s) => s.kind === kind)
      const contacts = items.filter((s): s is ProviderService<'contacts'> => s.kind === 'contacts')
      const service = value?.service
      const selectedContacts = contacts.find((item) =>
        selections.contacts === undefined
          ? item.provider === service?.provider && item.account === service.account
          : same(item, selections.contacts),
      )
      const common = {
        ...props,
        contacts: selectedContacts,
        source: value?.route?.source,
        remote,
        onDirtyChange,
      }
      const key = JSON.stringify([remote, service && identity(service), value?.route?.request])
      function menu(list: Services, which: ProviderServiceKind, selected?: Service) {
        const people = which === 'contacts'
        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                disabled={pending}
                label={people ? 'Choose contacts account' : 'Choose account'}
              >
                {people ? <ContactRound /> : <Users />}
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {list.map((item) => (
                <DropdownMenuItem
                  key={JSON.stringify(identity(item))}
                  onSelect={() => controller?.choose(which, item)}
                >
                  {item.label ?? item.provider + ' · ' + item.account}
                  {item.label &&
                    list.some((other) => other !== item && other.label === item.label) &&
                    ' · ' + item.account.slice(-8)}
                  {same(item, selected) && (
                    <CheckIcon aria-hidden="true" className="ml-auto size-4" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )
      }
      return (
        <div className="flex h-full min-h-0 flex-col">
          <div className="flex gap-1">
            {!value?.rich && contacts.length > 0 && menu(contacts, 'contacts', selectedContacts)}
            {(options.length > 1 || !value || value.route) &&
              options.length > 0 &&
              menu(options, kind, service)}
          </div>
          <div className="min-h-0 flex-1">
            {!value ? (
              mail && held && !options.length ? (
                <held.render {...props} />
              ) : selections[kind]?.provider === 'proton' && unavailable ? (
                <RecoveryNotice
                  error={unavailable}
                  operation={kind === 'mail' ? 'threads' : 'events'}
                  retry={controller.refresh}
                />
              ) : (
                <p className="type-label p-4">Choose an available account.</p>
              )
            ) : value.rich ? (
              <value.rich.render {...props} />
            ) : value.service.kind === 'mail' ? (
              <MailView key={key} {...common} service={value.service} />
            ) : (
              <CalendarView key={key} {...common} service={value.service} />
            )}
          </div>
        </div>
      )
    }
    return {
      id: kind,
      label: mail ? 'Mail' : 'Calendar',
      icon: mail ? Mail : CalendarDays,
      order: mail ? 10 : 20,
      shortcut: mail ? '⇧⌘M' : '⇧⌘C',
      keepMounted: true,
      sidebar: 'own',
      render: View,
      unreadAtom: atom((get) => {
        const unread = get(binding)?.rich?.unreadAtom
        return unread ? get(unread) : null
      }),
    }
  }
  const apps = [app('mail'), app('calendar')]
  return {
    info: COMMUNICATIONS_INFO,
    settingsSections: [
      {
        id: 'service-accounts',
        within: 'service-accounts',
        label: 'Accounts',
        files: [],
        headings: [],
        Component: Settings,
      },
    ],
    vault,
    events: {
      'services-changed': ({ remote }, store) => {
        const current = store.get(active)
        if (current?.remote === remote) current.refresh()
      },
    },
    sidebarApps: atom((get) =>
      apps.filter((a) => {
        const kind = a.id === 'mail' ? 'mail' : 'calendar'
        return (
          get(services).some((s) => s.kind === kind) ||
          (kind === 'mail' && get(recovery)) ||
          (get(saved)[kind]?.provider === 'proton' && get(availability)[kind]?.code === 'revoked')
        )
      }),
    ),
    documentActions: TaskAction,
  } satisfies RendererPlugin
}
