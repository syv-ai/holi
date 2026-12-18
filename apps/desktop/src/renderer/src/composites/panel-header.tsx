import { useEffect, useRef } from 'react'
import { Kbd } from '@/components/ui/kbd'
import { IconButton } from './icon-button'
import type { IconGlyph } from '@/lib/icon-glyph'
import { cn } from '@/lib/cn'
import { matchHotkey } from '@/lib/hotkey'

export interface HeaderAction {
  icon: IconGlyph
  label: string
  hotkey?: string
  onSelect: () => void
  hidden?: boolean
}

export function PanelHeader({
  children,
  actions,
  close,
  extra,
  className,
}: {
  children: React.ReactNode
  actions?: HeaderAction[]
  close?: HeaderAction
  extra?: React.ReactNode
  className?: string
}): React.JSX.Element {
  const controls = [...(actions ?? []), ...(close ? [close] : [])].filter((a) => !a.hidden)

  const controlsRef = useRef(controls)
  controlsRef.current = controls
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      for (const a of controlsRef.current) {
        if (a.hotkey && matchHotkey(e, a.hotkey)) {
          e.preventDefault()
          a.onSelect()
          return
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <header
      data-slot="panel-header"
      className={cn(
        'flex h-11 shrink-0 items-center gap-2 border-b border-divider px-3 text-xs',
        className,
      )}
    >
      {children}
      {controls.length > 0 && (
        <div className="ml-auto flex items-center gap-1">
          {extra}
          {controls.map((a, i) => (
            <IconButton
              key={i}
              label={a.label}
              tooltip={
                a.hotkey ? (
                  <span className="inline-flex items-center gap-1.5">
                    {a.label}
                    <Kbd>{a.hotkey}</Kbd>
                  </span>
                ) : undefined
              }
              onClick={a.onSelect}
            >
              <a.icon className="size-4" />
            </IconButton>
          ))}
        </div>
      )}
    </header>
  )
}
