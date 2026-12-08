/**
 * The chat input's scope chip (docs/features/radar.md, Ask Radar): which
 * scope the input and the conversation are about, Everything, a project or a
 * case, and a picker to choose another. The choice is the rail's own
 * (`scopeAtom`), so Focus's rail, its open tasks and the chip follow one.
 */
import { useAtom, useSetAtom } from 'jotai'
import { Briefcase, FolderKanban, Layers } from 'lucide-react'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ShortcutKeys } from '@/composites/shortcut-keys'
import type { Scope } from '../shared/scopes'
import { chatTargetAtom, nextUpShownAtom, scopeAtom, scopePickerAtom } from './state'
import { CHAT_KEYS } from './use-chat-keys'
import { useScope } from './use-scope'

const ICON = { all: Layers, project: FolderKanban, case: Briefcase } as const

/** A case's project, said after its title, so two cases of one name part. */
function within(scope: Scope, scopes: readonly Scope[]): string | null {
  if (scope.kind !== 'case' || scope.parent === undefined || scope.parent === 'all') return null
  return scopes.find((s) => s.id === scope.parent)?.title ?? null
}

export function ScopeChip(): React.JSX.Element {
  const { scopes, scope } = useScope()
  const [open, setOpen] = useAtom(scopePickerAtom)
  const setScope = useSetAtom(scopeAtom)
  const setTarget = useSetAtom(chatTargetAtom)
  const setShown = useSetAtom(nextUpShownAtom)
  const Icon = ICON[scope.kind]
  const choose = (s: Scope) => {
    setScope(s.id)
    setTarget({ to: 'next' })
    setShown(null)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button variant="outline" size="xs" aria-label={`Scope: ${scope.title}`}>
              <Icon aria-hidden />
              <span className="max-w-40 truncate">{scope.title}</span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>
          Choose what this is about
          <ShortcutKeys keys={CHAT_KEYS.scopes} />
        </TooltipContent>
      </Tooltip>
      <PopoverContent variant="flush" align="start">
        <Command>
          <CommandInput placeholder="Find a project or case" />
          <CommandList>
            <CommandEmpty>No project or case by that name.</CommandEmpty>
            <CommandGroup>
              {scopes.map((s) => {
                const ItemIcon = ICON[s.kind]
                const parent = within(s, scopes)
                return (
                  <CommandItem
                    key={s.id}
                    value={`${s.title} ${parent ?? ''} ${s.id}`}
                    data-checked={s.id === scope.id}
                    onSelect={() => choose(s)}
                  >
                    <ItemIcon aria-hidden />
                    <span className="truncate">{s.title}</span>
                    {parent !== null && (
                      <span className="truncate text-xs text-muted-foreground">{parent}</span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
