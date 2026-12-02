import type { ComponentProps, ReactNode } from 'react'
import { ChevronDownIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/cn'

/**
 * A document's Properties above its text: a quiet "Properties" toggle that
 * folds the rows under it. A task's fields and a note's frontmatter both sit
 * in one, so the two read as the same thing. `failed` turns the chevron
 * destructive: the last write did not land (the toast says why), until one
 * does.
 */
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

/** A property's value, or a muted Empty while it has none. A long value ends
 *  in an ellipsis rather than leaving its row. */
export function PropertyValue({
  set,
  icon,
  children,
}: {
  set: boolean
  /** Leads the value: a status's icon, the people. */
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

/**
 * One property as a row: its name on the left, its value on the right, the
 * whole line one ghost button tinted under the pointer that opens whatever
 * edits it. Trigger props land on the button itself, so a picker anchors to it.
 */
export function PropertyRow({
  label,
  icon,
  set,
  valueIcon,
  children,
  ...props
}: {
  label: ReactNode
  /** The property's mark before its name. */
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
