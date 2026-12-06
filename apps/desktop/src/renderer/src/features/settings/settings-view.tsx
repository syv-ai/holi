// ReUI block: @reui/profile-9 (`npx shadcn@latest view @reui/profile-9` shows the published source)
/**
 * The open settings page: its title and one line, then its cards. With the
 * nav out of sight (the sidebar folded to its rail, or a phone) a picker in
 * the heading reaches the other pages.
 */
import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useRef, useState } from 'react'
import type { SettingTarget } from '@holi/shared'
import { SettingsLayerContext } from './settings-layer-context'
import { Segmented } from './settings-kit'

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { settingsSectionAtom } from '@/state/settings-section'
import { activeRemoteAtom } from '@/state/vaults'

import { pageFor, settingsGroupsAtom } from './settings-pages'
import { SettingsVisibilityContext } from './settings-visibility'

export function SettingsView({ navHidden, visible }: { navHidden: boolean; visible: boolean }) {
  const groups = useAtomValue(settingsGroupsAtom)
  const [section, setSection] = useAtom(settingsSectionAtom)
  const remote = useAtomValue(activeRemoteAtom)
  const page = pageFor(groups, section)
  const Page = page.Component
  const scroller = useRef<HTMLDivElement>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [target, setTarget] = useState<SettingTarget>('local')

  useEffect(() => {
    if (!visible) setPickerOpen(false)
  }, [visible])

  // A new page starts at its top, not where the last one was scrolled to.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
  }, [page.id])

  return (
    <SettingsVisibilityContext.Provider value={visible}>
      <div
        ref={scroller}
        data-slot="settings-view"
        aria-hidden={!visible || undefined}
        inert={!visible}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-8 p-3 sm:p-4 lg:p-6">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <h1 className="truncate text-xl font-semibold tracking-tight">{page.label}</h1>
              {page.description ? <p className="type-label">{page.description}</p> : null}
            </div>
            {navHidden ? (
              <Select
                open={visible && pickerOpen}
                onOpenChange={setPickerOpen}
                value={page.id}
                onValueChange={setSection}
              >
                <SelectTrigger aria-label="Settings page" className="shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  {groups.map((group) => (
                    <SelectGroup key={group.id}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.pages.map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
          {['general', 'editor', 'appearance', 'commits', 'updates'].includes(page.id) ? (
            <div className="flex flex-col items-start gap-2">
              <Segmented
                label="Settings layer"
                value={target}
                onChange={setTarget}
                choices={[
                  { value: 'committed', label: 'Vault' },
                  { value: 'local', label: 'Your overrides' },
                ]}
              />
              <p className="type-label">
                {target === 'committed'
                  ? 'Editing app.yaml, shared with the vault. Your overrides still take precedence.'
                  : 'Editing app.local.yaml on this machine. Reset an override to follow the vault again.'}
              </p>
            </div>
          ) : null}
          {remote === null ? null : (
            // Keyed by page and vault: a page's local state never outlives either.
            <div key={`${page.id}:${remote}`} className="flex flex-col gap-8">
              <SettingsLayerContext.Provider
                value={
                  ['general', 'editor', 'appearance', 'commits', 'updates'].includes(page.id)
                    ? target
                    : null
                }
              >
                <Page remote={remote} visible={visible} plugin={page.plugin} nested={page.nested} />
              </SettingsLayerContext.Provider>
            </div>
          )}
        </div>
      </div>
    </SettingsVisibilityContext.Provider>
  )
}
