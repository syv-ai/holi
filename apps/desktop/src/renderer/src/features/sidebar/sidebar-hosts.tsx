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

export function SidebarHostsProvider({
  hosted,
  shown,
  children,
}: {
  hosted: boolean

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

export function useSidebarHosted(): boolean {
  return useContext(SidebarHostsContext)?.hosted ?? false
}

export function useSidebarShown(): boolean {
  const context = useContext(SidebarHostsContext)
  return (context?.hosted ?? false) && (context?.shown ?? false)
}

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
