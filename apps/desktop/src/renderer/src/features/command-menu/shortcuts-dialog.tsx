import { Fragment, useMemo, useRef, useState } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'

import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { hotkeyLabels } from '@/lib/hotkey'
import {
  liveShortcuts,
  SHORTCUT_GROUPS,
  SHORTCUTS,
  type ShortcutGroup,
  type ShortcutLine,
} from '@/lib/shortcuts'
import {
  liveShortcutIdsAtom,
  runShortcutAtom,
  shortcutTableAtom,
  shortcutsDialogOpenAtom,
} from '@/state/shortcuts'
import { isMac } from '@/lib/platform'
import { EmptyState } from '@/composites/empty-state'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

function shortcutSections(
  live: ReadonlySet<string>,
  query: string,
  mac: boolean,
  table: typeof SHORTCUTS,
): { group: ShortcutGroup; lines: ShortcutLine[] }[] {
  const term = query.trim().toLowerCase()
  const lines = liveShortcuts(live, table)
  return SHORTCUT_GROUPS.flatMap((group) => {
    const inGroup = lines.filter((line) => {
      if (line.group !== group) return false
      if (term === '') return true
      const keys = line.specs.flatMap((spec) => hotkeyLabels(spec, mac))
      return [group, line.label, ...keys, line.gesture ?? ''].join(' ').toLowerCase().includes(term)
    })
    return inGroup.length > 0 ? [{ group, lines: inGroup }] : []
  })
}

function keysName(line: ShortcutLine, mac: boolean): string {
  if (line.gesture !== undefined) return line.gesture
  return line.specs.map((spec) => hotkeyLabels(spec, mac).join(' ')).join(' or ')
}

function Keys({ specs, mac }: { specs: string[]; mac: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {specs.map((spec, index) => {
        const labels = hotkeyLabels(spec, mac)
        return (
          <Fragment key={spec}>
            {index > 0 ? <span className="type-caption">or</span> : null}
            <KbdGroup>
              {labels.map((label) => (
                <Kbd key={label} className="group-data-selected/command-item:bg-background">
                  {label}
                </Kbd>
              ))}
            </KbdGroup>
          </Fragment>
        )
      })}
    </div>
  )
}

export function ShortcutsDialog() {
  const [open, setOpen] = useAtom(shortcutsDialogOpenAtom)
  const live = useAtomValue(liveShortcutIdsAtom)
  const table = useAtomValue(shortcutTableAtom)
  const runShortcut = useSetAtom(runShortcutAtom)
  const [query, setQuery] = useState('')
  const vim = useVimField('shortcuts-search', query)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const pending = useRef<string | null>(null)
  const mac = isMac()

  const sections = useMemo(
    () => shortcutSections(live, query, mac, table),
    [live, query, mac, table],
  )

  function handleOpenChange(next: boolean) {
    if (!next) setQuery('')
    setOpen(next)
  }

  function choose(id: string) {
    pending.current = id
    handleOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          returnFocus.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
          event.preventDefault()
          searchRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const back = returnFocus.current
          returnFocus.current = null
          if (back?.isConnected) back.focus()
          const id = pending.current
          pending.current = null
          if (id !== null) runShortcut(id)
        }}
        size="tall"
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Keys that work in Holi right now. Choose one to run it.
          </DialogDescription>
        </DialogHeader>

        {}
        <Command shouldFilter={false} label="Search keyboard shortcuts">
          <CommandInput
            ref={searchRef}
            value={query}
            onValueChange={setQuery}
            placeholder="Search shortcuts"
            {...vim.vimFieldProps}
          />
          <div className="px-2">
            <VimFieldMode mode={vim.vimFieldMode} />
          </div>
          <CommandList label="Keyboard shortcuts">
            {sections.map(({ group, lines }) => (
              <CommandGroup key={group} heading={group}>
                {lines.map((line) => (
                  <CommandItem
                    key={line.label}
                    value={`${group}: ${line.label}`}
                    aria-label={`${line.label}, ${keysName(line, mac)}`}
                    disabled={line.run === undefined}
                    onSelect={() => {
                      if (line.run !== undefined) choose(line.run)
                    }}
                  >
                    <span className="min-w-0 flex-1 truncate">{line.label}</span>
                    <CommandShortcut className="tracking-normal">
                      {line.gesture === undefined ? (
                        <Keys specs={line.specs} mac={mac} />
                      ) : (
                        line.gesture
                      )}
                    </CommandShortcut>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {sections.length === 0 ? (
              <EmptyState
                title="No shortcuts found"
                description="Try an action, a section or a key name."
                action={{
                  label: 'Clear search',
                  onClick: () => {
                    setQuery('')
                    searchRef.current?.focus()
                  },
                }}
                className="h-auto"
              />
            ) : null}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
