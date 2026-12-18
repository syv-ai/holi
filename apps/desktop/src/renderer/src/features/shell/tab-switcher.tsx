import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'

import { Button } from '@/components/ui/button'
import { Command, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'

import { tabSwitch, type TabSwitch, type TabSwitchEvent } from './tab-switch'

export interface SwitcherRow {
  name: string
  content: ReactNode
}

const SwitcherToggle = createContext<{ toggle: () => void; open: boolean } | null>(null)

export function TabSwitcherButton({ onClick, ...props }: ComponentProps<typeof Button>) {
  const switcher = useContext(SwitcherToggle)
  return (
    <Button
      {...props}
      type="button"
      data-tab-switcher-toggle=""
      aria-haspopup="true"
      aria-expanded={switcher?.open ?? false}
      onClick={(event) => {
        onClick?.(event)
        switcher?.toggle()
      }}
    />
  )
}

export function TabSwitcher({
  order,
  active,
  onSelect,
  row,
  children,
}: {
  order: readonly string[]
  active: string | null
  onSelect: (id: string) => void
  row: (id: string) => SwitcherRow
  children: ReactNode
}) {
  const [state, setState] = useState<TabSwitch>(null)
  const current = useRef<TabSwitch>(null)
  const select = useRef(onSelect)
  select.current = onSelect
  const strip = useRef(order)
  strip.current = order
  const activeRef = useRef(active)
  activeRef.current = active
  const listRef = useRef<HTMLDivElement>(null)

  const send = useRef((event: TabSwitchEvent) => {
    const result = tabSwitch(current.current, event)
    current.current = result.state
    setState(result.state)
    if (result.select !== undefined) select.current(result.select)
  }).current

  useShortcutHandlers({
    'tab.next': (_, key) =>
      send({ kind: 'step', step: 1, held: key?.ctrlKey === true, order, active }),
    'tab.previous': (_, key) =>
      send({ kind: 'step', step: -1, held: key?.ctrlKey === true, order, active }),
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (current.current === null) return
      const pinned = current.current.pinned === true
      if (e.type === 'keyup' && !e.ctrlKey) {
        send({ kind: 'release', order: strip.current })
      } else if (pinned && e.type === 'keydown' && /^(Enter|ArrowDown|ArrowUp)$/.test(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'Enter') send({ kind: 'commit', order: strip.current })
        else {
          const step = e.key === 'ArrowDown' ? 1 : -1
          send({ kind: 'step', step, held: true, order: strip.current, active: activeRef.current })
        }
      } else if (e.type === 'keydown' && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        send({ kind: 'cancel' })
      }
    }
    const onBlur = (): void => send({ kind: 'cancel' })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [send])

  useEffect(() => {
    if (state === null) return
    const frame = requestAnimationFrame(() =>
      listRef.current
        ?.querySelector('[data-selected="true"]')
        ?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [state])

  const toggle = (): void => {
    if (current.current !== null) send({ kind: 'cancel' })
    else send({ kind: 'open', order: strip.current, active: activeRef.current })
  }

  const rows = state === null ? [] : state.order.map((id) => ({ id, ...row(id) }))
  const selected = state === null ? undefined : rows[state.at]

  return (
    <Popover
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) send({ kind: 'cancel' })
      }}
    >
      <SwitcherToggle.Provider value={{ toggle, open: state !== null }}>
        <PopoverAnchor asChild>{children}</PopoverAnchor>
      </SwitcherToggle.Provider>
      <PopoverContent
        align="center"
        variant="flush"
        size="lg"
        role="group"
        aria-label="Switch tab"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          const target = event.target
          if (target instanceof Element && target.closest('[data-tab-switcher-toggle]')) {
            event.preventDefault()
          }
        }}
      >
        {}
        <Command
          shouldFilter={false}
          disablePointerSelection
          label="Switch tab"
          value={String(state?.at ?? 0)}
        >
          <CommandList ref={listRef} label="Open tabs">
            {rows.map((entry, index) => (
              <CommandItem
                key={entry.id}
                value={String(index)}
                aria-label={entry.name}
                onPointerDown={(event) => {
                  if (event.button !== 0) return
                  event.preventDefault()
                  send({ kind: 'choose', id: entry.id, order: strip.current })
                }}
                onContextMenu={(event) => event.preventDefault()}
              >
                {entry.content}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
      {}
      <span aria-live="polite" className="sr-only">
        {selected?.name ?? ''}
      </span>
    </Popover>
  )
}
