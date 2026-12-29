import { atom, useAtomValue, useSetAtom, useStore, type Atom } from 'jotai'
import { CalendarDays, CheckIcon, Mail, Users, ContactRound } from 'lucide-react'
import type { TaskSource, ProviderService } from '@holi/shared'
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
import { communications } from './service-cap'
import { CalendarView } from './calendar-view'
import { MailView } from './mail-view'

type Services = Awaited<ReturnType<typeof communications.list>>
type Extension = {
  provider: string
  apps: readonly SidebarApp[]
  account: Atom<string | null | undefined>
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

export function communicationsRenderer(extensions: readonly Extension[]) {
  const services = atom<Services>([])
  const active = atom<{ remote: string; refresh: () => void } | null>(null)
  type Choice = { provider: string; account?: string; source?: TaskSource; request?: number }
  const choices = atom<Partial<Record<Kind, Choice>>>({})
  const contactKey = (service: Services[number]) =>
    JSON.stringify([service.kind, service.provider, service.account])
  const contactChoice = atom<Record<string, Choice>>({})
  const requestId = atom(0)
  const recovery = atom((get) =>
    extensions
      .find((e) => get(enabledPluginsAtom).has(e.provider) && get(e.recovery))
      ?.apps.find((a) => a.id === 'mail'),
  )
  function vault(remote: string, store: PluginStore) {
    let generation = 0
    function refresh() {
      const request = ++generation
      void communications
        .list(remote)
        .catch(() => [])
        .then((items) => {
          if (request !== generation) return
          const available = items.filter((item) =>
            item.kind === 'mail'
              ? item.operations.includes('threads') && item.operations.includes('messages')
              : item.kind === 'calendar'
                ? item.operations.includes('events') && item.operations.includes('calendars')
                : item.operations.includes('addressBooks') && item.operations.includes('contacts'),
          )
          store.set(contactChoice, (previous) =>
            Object.fromEntries(
              Object.entries(previous).filter(([kind, choice]) =>
                available.some(
                  (item) =>
                    item.kind === 'contacts' &&
                    item.provider === choice.provider &&
                    item.account === choice.account &&
                    available.some((service) => contactKey(service) === kind),
                ),
              ),
            ),
          )
          store.set(choices, (previous) =>
            Object.fromEntries(
              Object.entries(previous).filter(([kind, choice]) =>
                available.some(
                  (s) =>
                    s.kind === kind &&
                    s.provider === choice.provider &&
                    (!choice.account || s.account === choice.account),
                ),
              ),
            ),
          )
          store.set(services, available)
        })
    }
    store.set(active, { remote, refresh })
    refresh()
    return () => {
      generation++
      store.set(active, null)
      store.set(choices, {})
      store.set(contactChoice, {})
      store.set(requestId, (n) => n + 1)
      store.set(services, [])
    }
  }
  function TaskAction({
    path,
    afterClose,
  }: {
    path: string
    afterClose: (action: () => void) => void
  }) {
    const source = useAtomValue(tasksAtom).get(path)?.source
    const remote = useAtomValue(activeRemoteAtom)
    const items = useAtomValue(services)
    const open = useSetAtom(openTabAtom)
    const store = useStore()
    if (!source || source.vault !== remote || !items.some((item) => matches(item, source)))
      return null
    return (
      <DropdownMenuItem
        onSelect={() => {
          const request = store.get(requestId) + 1
          store.set(requestId, request)
          const current = () =>
            store.get(requestId) === request &&
            store.get(active)?.remote === remote &&
            store.get(services).some((item) => matches(item, source))
          afterClose(async () => {
            if (!current()) return
            const extension = extensions.find((e) => e.provider === source.provider)
            const kind = kindOf(source)
            if (extension && !(await extension.navigateSource(store, source, current))) {
              if (current()) toast.error('Could not open this account.')
              return
            }
            if (!current()) return
            store.set(choices, (old) => ({
              ...old,
              [kind]: extension
                ? { provider: source.provider }
                : { provider: source.provider, account: source.account, source, request },
            }))
            open({ kind: 'app', id: kind })
          })
        }}
      >
        Open source
      </DropdownMenuItem>
    )
  }
  function app(kind: Kind): SidebarApp {
    const mail = kind === 'mail'
    const binding = atom((get) => {
      const items = get(services)
      const choice = get(choices)[kind]
      const available = items.filter((s) => s.kind === kind)
      const first = available.find((s) => s.provider === choice?.provider) ?? available[0]
      if (!first) return null
      const extension = extensions.find((e) => e.provider === first.provider)
      const selected = extension ? get(extension.account) : choice?.account
      const service =
        available.find((s) => s.provider === first.provider && s.account === selected) ?? first
      if (service.kind === 'contacts') return null
      const rich =
        selected == null || selected === service.account
          ? extension?.apps.find((a) => a.id === kind)
          : undefined
      const linked = choice?.source && matches(service, choice.source) ? choice.source : undefined
      const contacts = items.find(
        (s): s is ProviderService<'contacts'> =>
          s.kind === 'contacts' && s.provider === service.provider && s.account === service.account,
      )
      const options = available.filter(
        (s, i) =>
          !extensions.some((e) => e.provider === s.provider) ||
          available.findIndex((other) => other.provider === s.provider) === i,
      )
      return { service, rich, contacts, source: linked, request: choice?.request, options }
    })
    function View(props: { visible?: boolean; focused?: boolean }) {
      const remote = useAtomValue(activeRemoteAtom)
      const value = useAtomValue(binding)
      const choose = useSetAtom(choices)
      const chooseContacts = useSetAtom(contactChoice)
      const selections = useAtomValue(contactChoice)
      const allServices = useAtomValue(services)
      const held = useAtomValue(recovery)
      if (!remote) return null
      if (!value) return mail && held ? <held.render {...props} /> : null
      const { service, source, rich, options, request } = value
      const key = JSON.stringify([remote, service, request])
      const target = contactKey(service)
      const selectedContacts = selections[target]
      const availableContacts = allServices.filter(
        (item): item is ProviderService<'contacts'> => item.kind === 'contacts',
      )
      const contacts = selectedContacts
        ? availableContacts.find(
            (item) =>
              item.provider === selectedContacts.provider &&
              item.account === selectedContacts.account,
          )
        : value.contacts
      const common = { ...props, contacts, source, remote }
      return (
        <div className="flex h-full min-h-0 flex-col">
          {!rich && availableContacts.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="Choose contacts account">
                  <ContactRound />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem
                  onSelect={() =>
                    chooseContacts((previous) => {
                      const next = { ...previous }
                      delete next[target]
                      return next
                    })
                  }
                >
                  Use matching account
                  {!selectedContacts && <CheckIcon aria-hidden="true" className="ml-auto size-4" />}
                </DropdownMenuItem>
                {availableContacts.map((item) => (
                  <DropdownMenuItem
                    key={JSON.stringify([item.provider, item.account])}
                    onSelect={() =>
                      chooseContacts((previous) => ({
                        ...previous,
                        [target]: { provider: item.provider, account: item.account },
                      }))
                    }
                  >
                    {item.label ?? item.provider + ' · ' + item.account}
                    {item.label &&
                      availableContacts.some(
                        (other) => other !== item && other.label === item.label,
                      ) &&
                      ' · ' + item.account.slice(-8)}
                    {selectedContacts?.provider === item.provider &&
                      selectedContacts.account === item.account && (
                        <CheckIcon aria-hidden="true" className="ml-auto size-4" />
                      )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {options.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="Choose account">
                  <Users />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                {options.map((item) => (
                  <DropdownMenuItem
                    key={JSON.stringify([item.provider, item.account])}
                    onSelect={() =>
                      choose((previous) => ({
                        ...previous,
                        [kind]: { provider: item.provider, account: item.account },
                      }))
                    }
                  >
                    {item.provider} · {item.account}
                    {service.provider === item.provider && service.account === item.account && (
                      <CheckIcon aria-hidden="true" className="ml-auto size-4" />
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <div className="min-h-0 flex-1">
            {rich ? (
              <rich.render {...props} />
            ) : service.kind === 'mail' ? (
              <MailView key={key} {...common} service={service} />
            ) : (
              <CalendarView key={key} {...common} service={service} />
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
    vault,
    events: {
      'services-changed': ({ remote }, store) => {
        const current = store.get(active)
        if (current?.remote === remote) current.refresh()
      },
    },
    sidebarApps: atom((get) =>
      apps.filter(
        (a) => get(services).some((s) => s.kind === a.id) || (a.id === 'mail' && get(recovery)),
      ),
    ),
    documentActions: TaskAction,
  } satisfies RendererPlugin
}
