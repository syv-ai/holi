/**
 * The shell's one sidebar lends each app two places to draw in: its header
 * row and its body (`docs/features/sidebar.md`, One sidebar). An app's view
 * keeps its own state and puts its sidebar part there through a portal, so
 * the part and the view stay one React tree while the shell's sidebar, its
 * width, edge and motion stay the shell's.
 *
 * Where the shell lends no places (a phone, where the sidebar is a sheet),
 * `useSidebarHosted` is false and an app lays its column out itself.
 */
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'

type Slot = 'header' | 'body'
type Hosts = Readonly<Record<string, Partial<Record<Slot, HTMLElement>>>>

interface SidebarHostsValue {
  hosted: boolean
  shown: boolean
  hosts: Hosts
  register: (id: string, slot: Slot, el: HTMLElement | null) => void
}

const SidebarHostsContext = createContext<SidebarHostsValue | null>(null)

/** Around the shell: the sidebar's places and the views that draw in them
 *  both sit inside it. `hosted` is off where the sidebar is a sheet (a
 *  phone); it is a value rather than a missing provider so that crossing
 *  that width does not remount the shell. */
export function SidebarHostsProvider({
  hosted,
  shown,
  children,
}: {
  hosted: boolean
  /** The sidebar is open, so what an app puts in it can be seen. */
  shown: boolean
  children: ReactNode
}) {
  const [hosts, setHosts] = useState<Hosts>({})
  const register = useCallback((id: string, slot: Slot, el: HTMLElement | null) => {
    setHosts((current) => {
      if ((current[id]?.[slot] ?? null) === el) return current
      const next = { ...current[id] }
      if (el === null) delete next[slot]
      else next[slot] = el
      return { ...current, [id]: next }
    })
  }, [])
  const value = useMemo(
    () => ({ hosted, shown, hosts, register }),
    [hosted, shown, hosts, register],
  )
  return <SidebarHostsContext.Provider value={value}>{children}</SidebarHostsContext.Provider>
}

/** One place in the sidebar, for the app `id` to draw its `slot` in. */
export function SidebarHost({
  id,
  slot,
  className,
}: {
  id: string
  slot: Slot
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const register = useContext(SidebarHostsContext)?.register
  useLayoutEffect(() => {
    if (!register) return
    register(id, slot, ref.current)
    return () => register(id, slot, null)
  }, [id, slot, register])
  return <div ref={ref} data-sidebar-host={`${id}:${slot}`} className={className} />
}

/** Whether the shell's sidebar holds this app's column. */
export function useSidebarHosted(): boolean {
  return useContext(SidebarHostsContext)?.hosted ?? false
}

/** Whether the shell's sidebar holds this app's column and is open: a
 *  control an app keeps only in its column needs a place in the view while
 *  the sidebar is folded. */
export function useSidebarShown(): boolean {
  const context = useContext(SidebarHostsContext)
  return (context?.hosted ?? false) && (context?.shown ?? false)
}

/**
 * An app's part of the shell's sidebar: `header` in its header row, the
 * children in its body. Renders nothing where the shell lends no places;
 * check `useSidebarHosted` and lay the column out in the view instead.
 */
export function SidebarPortal({
  app,
  header,
  children,
}: {
  app: string
  header: ReactNode
  children: ReactNode
}) {
  const context = useContext(SidebarHostsContext)
  const places = context?.hosted ? context.hosts[app] : undefined
  return (
    <>
      {places?.header ? createPortal(header, places.header) : null}
      {places?.body ? createPortal(children, places.body) : null}
    </>
  )
}
