import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/cn'
import { DRAWER_WIDTH, clampDrawerWidth } from '@/lib/drawer'
import { prefersReducedMotion } from '@/lib/motion'
import { PanelHeader, type HeaderAction } from './panel-header'

const KEY_STEP = 16

export function DrawerShell({
  id,
  width: wanted = DRAWER_WIDTH.default,
  onWidthChange,
  side,
  open,
  label,
  header,
  top,
  headerClassName,
  aside,
  actions,
  onClose,
  keepMounted = false,
  className,
  children,
}: {
  id: string
  width?: number
  onWidthChange?: (px: number) => void
  side: 'left' | 'right'
  open: boolean
  label: string
  header: React.ReactNode
  top?: React.ReactNode
  headerClassName?: string
  aside?: React.ReactNode
  actions?: HeaderAction[]
  onClose?: () => void
  keepMounted?: boolean
  className?: string
  children: React.ReactNode
}): React.JSX.Element | null {
  const width = clampDrawerWidth(wanted)
  const ref = useRef<HTMLElement>(null)

  const [present, setPresent] = useState(open)
  useEffect(() => {
    if (open) setPresent(true)
    else if (prefersReducedMotion()) setPresent(false)
  }, [open])

  const [resizing, setResizing] = useState(false)

  if (!present && !keepMounted) return null

  const store = (px: number) => onWidthChange?.(clampDrawerWidth(px))
  const grow = side === 'left' ? 1 : -1

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = ref.current
    if (el === null || e.button !== 0) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const startX = e.clientX
    let next = width
    let dragging = false
    const move = (ev: PointerEvent) => {
      if (!open) return
      if (!dragging) setResizing(true)
      dragging = true
      next = clampDrawerWidth(width + grow * (ev.clientX - startX))
      el.style.setProperty('--drawer-w', `${next}px`)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      if (dragging) {
        setResizing(false)
        store(next)
      }
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!open) return
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (dir === 0) return
    e.preventDefault()
    store(width + grow * dir * KEY_STEP)
  }

  return (
    <section
      ref={ref}
      data-slot="drawer"
      data-drawer={id}
      data-glass-ground=""
      data-side={side}
      data-state={open ? 'open' : 'closed'}
      data-appear={keepMounted ? undefined : ''}
      data-resizing={resizing ? '' : undefined}
      aria-label={label}
      style={{ '--drawer-w': `${width}px` } as React.CSSProperties}
      className={cn(
        'relative flex h-full shrink-0 overflow-clip',
        side === 'left' ? 'justify-end' : 'justify-start',
        className,
      )}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'width' && !open) setPresent(false)
      }}
    >
      <div
        data-drawer-body=""
        className="flex h-full w-(--drawer-w) shrink-0 flex-col"
        inert={!open}
      >
        {top}
        <PanelHeader
          actions={actions}
          close={onClose ? { icon: X, label: `Close ${label}`, onSelect: onClose } : undefined}
          className={cn('border-drawer-edge', headerClassName)}
        >
          {header}
          {aside !== undefined && (
            <span className="ml-auto shrink-0 type-caption tabular-nums">{aside}</span>
          )}
        </PanelHeader>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${label}`}
        aria-valuemin={DRAWER_WIDTH.min}
        aria-valuemax={DRAWER_WIDTH.max}
        aria-valuenow={width}
        tabIndex={open ? 0 : -1}
        hidden={!open}
        className={cn(
          'absolute inset-y-0 z-10 w-1.75 cursor-col-resize touch-none outline-none',
          'after:absolute after:inset-y-0 after:left-0.75 after:w-px after:bg-drawer-edge',
          'after:motion-respond hover:after:bg-divider focus-visible:ring-1 focus-visible:ring-ring',
          resizing && 'after:bg-divider',
          side === 'left' ? '-right-0.75' : '-left-0.75',
        )}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
      />
    </section>
  )
}

export function DrawerTitle({
  title,
  subtitle,
}: {
  title: string
  subtitle?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <span className="shrink-0 text-nav font-medium text-foreground">{title}</span>
      {subtitle !== undefined && (
        <span className="min-w-0 flex-1 truncate type-caption">{subtitle}</span>
      )}
    </>
  )
}
