import type { ComponentProps, ReactNode } from 'react'
import { ChevronDownIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/cn'

export function PropertiesSection({
  open,
  onOpenChange,
  failed = false,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  failed?: boolean
  children: ReactNode
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="mb-1 flex">
        <CollapsibleTrigger asChild>
          <Button variant="section" size="inline">
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                'motion-respond group-data-[state=closed]/button:-rotate-90',
                failed && 'text-destructive',
              )}
            />
            Properties
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function PropertyValue({
  set,
  icon,
  children,
}: {
  set: boolean
  icon?: ReactNode
  children?: ReactNode
}) {
  if (!set) return <span className="text-muted-foreground truncate">Empty</span>
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {icon}
      <span className="truncate">{children}</span>
    </span>
  )
}

export function PropertyRow({
  label,
  icon,
  set,
  valueIcon,
  children,
  ...props
}: {
  label: ReactNode
  icon?: ReactNode
  set: boolean
  valueIcon?: ReactNode
  children?: ReactNode
} & ComponentProps<typeof Button>) {
  return (
    <Button type="button" variant="ghost" size="field" {...props}>
      <span className="type-label flex w-28 shrink-0 items-center gap-2">
        {icon}
        <span className="truncate">{label}</span>
      </span>
      <PropertyValue set={set} icon={valueIcon}>
        {children}
      </PropertyValue>
    </Button>
  )
}
