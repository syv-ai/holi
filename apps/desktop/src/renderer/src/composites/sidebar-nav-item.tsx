import type { ComponentProps, ComponentType, ReactNode, SVGProps } from 'react'
import { Badge } from '@/components/ui/badge'
import { SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'

export function SidebarNavItem({
  icon: Icon,
  label,
  current = false,
  count = 0,
  countLabel,
  inProgress = false,
  children,
  className,
  ...props
}: Omit<ComponentProps<typeof SidebarMenuButton>, 'isActive' | 'children'> & {
  icon: ComponentType<SVGProps<SVGSVGElement>>
  label: string
  current?: boolean
  count?: number
  countLabel?: string
  inProgress?: boolean
  children?: ReactNode
}): React.JSX.Element {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        {...props}
        disabled={inProgress || props.disabled}
        isActive={current}
        aria-current={current ? 'page' : undefined}
        aria-label={
          inProgress
            ? `${label}, in progress`
            : count > 0 && countLabel !== undefined
              ? `${label}, ${count} ${countLabel}`
              : undefined
        }
        variant="fill"
        className={className}
      >
        <Icon aria-hidden="true" />
        <span>{label}</span>
        {children}
      </SidebarMenuButton>
      {inProgress ? (
        <SidebarMenuBadge aria-hidden="true">
          <Badge variant="info" size="sm">
            In progress
          </Badge>
        </SidebarMenuBadge>
      ) : count > 0 ? (
        <SidebarMenuBadge aria-hidden="true">{count}</SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  )
}
