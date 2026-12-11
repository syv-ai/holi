import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

function headingId(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function SettingsHeading({
  title,
  blurb,
}: {
  title: string
  blurb?: string
}): React.JSX.Element {
  return (
    <div
      data-heading={headingId(title)}
      className="flex scroll-mt-14 flex-col gap-0.5 pt-6 pb-1 first:pt-1"
    >
      <h3 className="type-eyebrow">{title}</h3>
      {blurb !== undefined && <p className="type-caption">{blurb}</p>}
    </div>
  )
}

export function SettingsList({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="divide-y divide-divider">{children}</div>
}

export function SettingsRow({
  label,
  description,
  meta,
  control,
  children,
  className,
  ref,
  ...rest
}: {
  ref?: React.Ref<HTMLDivElement>
  label: ReactNode
  description?: ReactNode
  meta?: ReactNode
  control?: ReactNode
  children?: ReactNode
  className?: string
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>): React.JSX.Element {
  return (
    <div ref={ref} className={cn('flex flex-col gap-2 py-3', className)} {...rest}>
      <div className="flex flex-wrap items-start justify-end gap-x-3 gap-y-2">
        <div className="flex min-w-0 grow basis-48 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{label}</span>
            {meta}
          </div>
          {description !== undefined && <p className="type-label text-pretty">{description}</p>}
        </div>
        {}
        {control !== undefined && <div className="min-w-0">{control}</div>}
      </div>
      {children}
    </div>
  )
}

export function SettingsNote({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}): React.JSX.Element {
  return <p className={cn('type-caption', className)}>{children}</p>
}
