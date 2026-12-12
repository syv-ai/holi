import { useAtom, useAtomValue } from 'jotai'

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { settingsSectionAtom } from '@/state/settings-section'
import { ChevronLeftIcon } from 'lucide-react'

import { pageFor, settingsGroupsAtom } from './settings-pages'

const ROW = 'hover:bg-foreground/5 data-active:bg-foreground/10 data-active:hover:bg-foreground/12'

export function SettingsNavHeader({ onBack }: { onBack: () => void }) {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={onBack} className={ROW}>
          <ChevronLeftIcon aria-hidden="true" />
          <span>Back</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

export function SettingsNavBody() {
  const groups = useAtomValue(settingsGroupsAtom)
  const [section, setSection] = useAtom(settingsSectionAtom)
  const active = pageFor(groups, section).id

  return (
    <nav aria-label="Settings" className="flex min-h-0 flex-1 flex-col overflow-auto">
      {groups.map((group) =>
        group.pages.length === 0 ? null : (
          <SidebarGroup key={group.id}>
            <SidebarGroupLabel variant="eyebrow">{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.pages.map((page) => {
                  const Icon = page.icon
                  const current = page.id === active
                  return (
                    <SidebarMenuItem key={page.id}>
                      <SidebarMenuButton
                        isActive={current}
                        aria-current={current ? 'page' : undefined}
                        onClick={() => setSection(page.id)}
                        className={ROW}
                      >
                        <Icon aria-hidden={true} />
                        <span>{page.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ),
      )}
    </nav>
  )
}
