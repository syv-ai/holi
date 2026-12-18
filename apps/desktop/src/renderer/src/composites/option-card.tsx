import type { ReactNode } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/cn'
import { IconTile } from '@/components/ui/icon-tile'

export function OptionCard({
  mark,
  title,
  badge,
  description,
  note,
  checked,
  disabled = false,
  onCheckedChange,
  className,
  ...rest
}: {
  mark: ReactNode
  title: string
  badge?: ReactNode
  description?: ReactNode
  note?: ReactNode
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  className?: string
} & Omit<React.ComponentProps<'label'>, 'children' | 'title' | 'onChange'>): React.JSX.Element {
  return (
    <Label
      data-disabled={disabled || undefined}
      className={cn(
        'cursor-pointer leading-normal font-normal data-disabled:cursor-not-allowed',
        className,
      )}
      {...rest}
    >
      <Card
        data-checked={checked || undefined}
        className="relative w-full bg-card/40 hover:bg-card/70 data-checked:bg-card/90"
      >
        <CardContent>
          <div className={cn('flex flex-col gap-3', disabled && 'opacity-60')}>
            <Checkbox
              className="absolute end-3 top-3"
              checked={checked}
              disabled={disabled}
              onCheckedChange={(next) => onCheckedChange(next === true)}
              aria-label={title}
            />
            <IconTile>{mark}</IconTile>
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold">{title}</span>
                {badge}
              </div>
              {description !== undefined && <p className="type-label text-pretty">{description}</p>}
              {note !== undefined && <p className="type-caption">{note}</p>}
            </div>
          </div>
        </CardContent>
      </Card>
    </Label>
  )
}
