/**
 * Settings, General: the vault's front page (docs/features/home.md), yours
 * and the vault's, each picked from the vault's notes, files, apps and views
 * and each reset on its own. Yours wins; with neither, a New tab.
 */
import { useAtomValue } from 'jotai'
import { useState } from 'react'
import { ChevronsUpDownIcon } from 'lucide-react'
import { DAILY_FRONT_PAGE, type SettingLayers, type SettingTarget } from '@holi/shared'

import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTabLook } from '@/features/shell/tab-look'
import { useSidebarApps } from '@/features/sidebar/sidebar-apps'
import { frontPageCandidateAtom } from '@/state/front-page'
import { APPS_KEY, BOARD_KEY, GRAPH_KEY, tabForPath, tabKey } from '@/state/tab-descriptor'
import { snapshotAtom } from '@/state/vaults'
import { SettingsFieldRow } from '../settings-kit'
import type { SettingsWrite } from '../use-vault-settings'

/** A choice: the value written, and what the picker calls it. */
type Choice = { value: string | null; label: string }

/** Everything that can be a front page in this vault, in the picker's
 *  groups: the default and the views, then the vault's apps and files. */
function useChoices(): { views: Choice[]; files: Choice[] } {
  const candidate = useAtomValue(frontPageCandidateAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const apps = useSidebarApps()
  const look = useTabLook()
  const viewKeys = [
    BOARD_KEY,
    GRAPH_KEY,
    APPS_KEY,
    ...apps.map((app) => tabKey({ kind: 'app', id: app.id })),
  ]
  const views: Choice[] = [
    { value: null, label: 'Default (New tab)' },
    { value: DAILY_FRONT_PAGE, label: 'Daily note' },
    ...viewKeys
      .filter((key) => candidate(key) !== null)
      .map((key) => ({ value: key, label: look(key).title })),
  ]
  const paths = [
    ...snapshot.dirs.filter((dir) => dir.endsWith('.app')),
    ...snapshot.docs.map((doc) => doc.path),
    ...snapshot.files.map((file) => file.path),
    ...Object.values(snapshot.claimed).flatMap(({ items, broken }) => [
      ...items.map((item) => item.path),
      ...broken.map((item) => item.path),
    ]),
  ]
  const files = paths
    .map((path) => tabKey(tabForPath(path)))
    .filter((key) => candidate(key) !== null)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => ({ value: key, label: key }))
  return { views, files }
}

function FrontPagePicker({
  id,
  label,
  value,
  onPick,
  emptyLabel = 'New tab',
}: {
  id: string
  label: string
  value: string | null
  onPick: (value: string | null) => void
  emptyLabel?: string
}) {
  const [open, setOpen] = useState(false)
  const { views, files } = useChoices()
  const look = useTabLook()
  const shown =
    value === null ? emptyLabel : value === DAILY_FRONT_PAGE ? 'Daily note' : look(value).title
  function pick(next: string | null) {
    setOpen(false)
    if (next !== value) onPick(next)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} variant="outline" size="sm" aria-label={`${label}: ${shown}`}>
          <span className="min-w-0 truncate">{shown}</span>
          <ChevronsUpDownIcon data-icon="inline-end" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" variant="flush" className="w-80" aria-label={label}>
        <Command>
          <CommandInput placeholder="Search notes, files, apps and views" />
          <CommandList>
            <CommandEmpty>Nothing in the vault matches.</CommandEmpty>
            <CommandGroup heading="Views">
              {views.map((choice) => (
                <CommandItem
                  key={choice.value ?? 'default'}
                  value={choice.label}
                  data-checked={choice.value === value}
                  onSelect={() => pick(choice.value)}
                >
                  {choice.label}
                </CommandItem>
              ))}
            </CommandGroup>
            {files.length > 0 ? (
              <CommandGroup heading="Notes and files">
                {files.map((choice) => (
                  <CommandItem
                    key={choice.value}
                    value={choice.label}
                    data-checked={choice.value === value}
                    onSelect={() => pick(choice.value)}
                  >
                    <span className="min-w-0 truncate">{choice.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

const LEVELS: readonly {
  layer: keyof SettingLayers
  target: SettingTarget
  title: string
  description: string
}[] = [
  {
    layer: 'user',
    target: 'local',
    title: 'Your front page',
    description: 'What the vault opens on for you, on this machine. It comes before the vault’s.',
  },
  {
    layer: 'vault',
    target: 'committed',
    title: 'Vault default',
    description: 'What the vault opens on for everyone who has not chosen their own.',
  },
]

export function FrontPageRows({ layers, write }: { layers: SettingLayers; write: SettingsWrite }) {
  return LEVELS.map(({ layer, target, title, description }) => (
    <SettingsFieldRow
      key={layer}
      title={title}
      description={description}
      htmlFor={`settings-front-page-${layer}`}
    >
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={layers[layer] === null}
          onClick={() => void write('frontPage', null, target)}
        >
          Reset
        </Button>
        <FrontPagePicker
          id={`settings-front-page-${layer}`}
          label={title}
          value={layers[layer]}
          emptyLabel={layer === 'user' && layers.vault !== null ? 'Use vault default' : 'New tab'}
          onPick={(value) => void write('frontPage', value, target)}
        />
      </div>
    </SettingsFieldRow>
  ))
}
