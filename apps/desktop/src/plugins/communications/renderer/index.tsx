import { atom, useAtomValue, useSetAtom, type Atom } from 'jotai'
import { ArrowLeft, CalendarDays, Mail } from 'lucide-react'
import type { TaskSource, ProviderService } from '@holi/shared'
import { IconButton } from '@/composites/icon-button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import {
  activeRemoteAtom,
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
  const target = atom<TaskSource | null>(null)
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
          const source = store.get(target)
          if (source && !available.some((s) => matches(s, source))) store.set(target, null)
          store.set(services, available)
        })
    }
    store.set(active, { remote, refresh })
    refresh()
    return () => {
      generation++
      store.set(active, null)
      store.set(target, null)
      store.set(services, [])
    }
  }
  function TaskAction({ path }: { path: string }) {
    const source = useAtomValue(tasksAtom).get(path)?.source
    const remote = useAtomValue(activeRemoteAtom)
    const items = useAtomValue(services)
    const open = useSetAtom(openTabAtom)
    const select = useSetAtom(target)
    if (!source || source.vault !== remote || !items.some((item) => matches(item, source)))
      return null
    return (
      <DropdownMenuItem
        onSelect={() => {
          select({ ...source })
          open({ kind: 'app', id: kindOf(source) })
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
      const source = get(target)
      const first = items.find((s) => s.kind === kind)
      if (!first) return null
      const extension = extensions.find((e) => e.provider === first.provider)
      const selected = extension ? get(extension.account) : null
      const linked = source && kindOf(source) === kind ? source : undefined
      const service = linked
        ? items.find((s) => matches(s, linked))
        : (items.find(
            (s) => s.kind === kind && s.provider === first.provider && s.account === selected,
          ) ?? first)
      if (!service || service.kind === 'contacts') return null
      const rich =
        !linked && selected === service.account
          ? extension?.apps.find((a) => a.id === kind)
          : undefined
      const contacts = items.find(
        (s): s is ProviderService<'contacts'> =>
          s.kind === 'contacts' && s.provider === service.provider && s.account === service.account,
      )
      return { service, rich, contacts, source: linked }
    })
    function View(props: { visible?: boolean; focused?: boolean }) {
      const remote = useAtomValue(activeRemoteAtom)
      const value = useAtomValue(binding)
      const clear = useSetAtom(target)
      if (!remote || !value) return null
      const { service, contacts, source, rich } = value
      if (rich) return <rich.render {...props} />
      const key = JSON.stringify([remote, service, source])
      const common = { ...props, contacts, source, remote }
      return (
        <div key={key} className="flex h-full min-h-0 flex-col">
          {source && (
            <IconButton
              label={mail ? 'Back to Mail' : 'Back to Calendar'}
              onClick={() => clear(null)}
            >
              <ArrowLeft />
            </IconButton>
          )}
          <div className="min-h-0 flex-1">
            {service.kind === 'mail' ? (
              <MailView {...common} service={service} />
            ) : (
              <CalendarView {...common} service={service} />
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
    sidebarApps: atom((get) => apps.filter((a) => get(services).some((s) => s.kind === a.id))),
    documentActions: TaskAction,
  } satisfies RendererPlugin
}
