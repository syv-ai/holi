import type { ReactNode } from 'react'
import { FramePanel } from '@/components/ui/frame'
import { IconTile } from '@/components/ui/icon-tile'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/cn'

export function SettingCard({
  mark,
  title,
  badge,
  description,
  note,
  control,
  children,
  pressable = false,
  disabled = false,
  className,
  ...rest
}: {
  mark: ReactNode
  title: string
  badge?: ReactNode
  description?: ReactNode
  note?: ReactNode
  control?: ReactNode
  children?: ReactNode
  pressable?: boolean
  disabled?: boolean
  className?: string
} & Omit<React.ComponentProps<'div'>, 'children' | 'title'>): React.JSX.Element {
  const row = (
    <>
      <IconTile aria-hidden="true">{mark}</IconTile>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{title}</span>
              {badge}
            </div>
            {description !== undefined && <p className="type-label text-pretty">{description}</p>}
            {note !== undefined && <p className="type-caption">{note}</p>}
          </div>
          {control !== undefined && <div className="flex shrink-0 pt-0.5">{control}</div>}
        </div>
        {children}
      </div>
    </>
  )
  const body = cn('flex w-full items-start gap-4', disabled && 'opacity-60')
  return (
    <FramePanel
      role="group"
      aria-label={title}
      data-disabled={disabled || undefined}
      className={cn('text-start', className)}
      {...rest}
    >
      {pressable ? (
        <Label
          className={cn(
            'cursor-pointer leading-normal font-normal',
            disabled && 'cursor-not-allowed',
          )}
        >
          <div className={body}>{row}</div>
        </Label>
      ) : (
        <div className={body}>{row}</div>
      )}
    </FramePanel>
  )
}
