import { useRef, useState, type DragEvent } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { PencilIcon, PlusIcon, XIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Input } from '@/components/ui/input'
import { IconButton } from '@/composites/icon-button'
import { TAB_MIME, tabDragAtom } from '@/features/shell/use-tab-drag'
import { runningPluginsAtom } from '@/state/plugins'
import { vaultSpacesAtom } from '@/state/shell-tabs'
import { allTabs } from '@/state/shell-workspace'
import {
  addSpace,
  moveTabToSpace,
  removeSpace,
  renameSpace,
  selectSpace,
  type Space,
} from '@/state/spaces'

/** The name a new space gets until the person types one: the first number
 *  no space has. */
function nextName(spaces: readonly Space[]): string {
  const taken = new Set(spaces.map((space) => space.name))
  let n = spaces.length + 1
  while (taken.has(`Space ${n}`)) n += 1
  return `Space ${n}`
}

/**
 * The vault's spaces, in the middle of the dock (docs/features/dock.md): one
 * pill per space with its name, how many tabs it holds and, inside it, the
 * agents that work there (the Agents mode's `spaceAgents`). A press goes to
 * the space; a tab dragged from the strip onto a pill moves there; + makes
 * a space and asks its name in place.
 */
export function SpaceSwitcher() {
  const [vs, change] = useAtom(vaultSpacesAtom)
  const SpaceAgents = useAtomValue(runningPluginsAtom).find((plugin) => plugin.agentsMode)
    ?.agentsMode?.spaceAgents
  const dragged = useAtomValue(tabDragAtom)
  const setDrag = useSetAtom(tabDragAtom)
  const [renaming, setRenaming] = useState<string | null>(null)
  /** The pill a dragged tab is over, when dropping it there would move it. */
  const [dropOn, setDropOn] = useState<string | null>(null)
  const only = vs.spaces.length < 2

  /** Whether the dragged tab would move to `space` if dropped on it. */
  const takes = (event: DragEvent, space: string): boolean =>
    dragged !== null &&
    event.dataTransfer.types.includes(TAB_MIME) &&
    moveTabToSpace(vs, dragged, space) !== vs

  return (
    <nav
      aria-label="Spaces"
      className="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-x-auto"
    >
      {vs.spaces.map((space) => {
        const active = space.id === vs.active
        const tabs = allTabs(space.ws).length
        return (
          <ContextMenu key={space.id}>
            <ContextMenuTrigger asChild>
              <div
                role="group"
                aria-label={space.name}
                data-space={space.id}
                data-active={active || undefined}
                data-drop={dropOn === space.id || undefined}
                onDragOver={(event) => {
                  const ok = takes(event, space.id)
                  if ((dropOn === space.id) !== ok) setDropOn(ok ? space.id : null)
                  if (!ok) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                }}
                onDragLeave={(event) => {
                  const to = event.relatedTarget
                  if (!(to instanceof Node) || !event.currentTarget.contains(to)) setDropOn(null)
                }}
                onDrop={(event) => {
                  const key = event.dataTransfer.getData(TAB_MIME) || dragged
                  setDropOn(null)
                  setDrag(null)
                  if (key === null) return
                  event.preventDefault()
                  change((spaces) => moveTabToSpace(spaces, key, space.id))
                }}
                className="bg-foreground/4 hover:bg-foreground/8 data-active:bg-foreground/12 data-drop:ring-ring motion-respond flex h-10 shrink-0 items-center gap-1 rounded-full px-1 data-drop:ring-2"
              >
                {renaming === space.id ? (
                  <SpaceNameField
                    name={space.name}
                    onDone={(name) => {
                      setRenaming(null)
                      if (name !== null) change((spaces) => renameSpace(spaces, space.id, name))
                    }}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-current={active ? 'page' : undefined}
                    aria-label={
                      tabs === 0
                        ? space.name
                        : `${space.name}, ${tabs} ${tabs === 1 ? 'tab' : 'tabs'}`
                    }
                    onClick={() => change((spaces) => selectSpace(spaces, space.id))}
                    onDoubleClick={() => setRenaming(space.id)}
                    className="text-muted-foreground aria-[current=page]:text-foreground"
                  >
                    <span className="max-w-32 truncate">{space.name}</span>
                    {tabs > 0 ? (
                      <span aria-hidden="true" className="text-muted-foreground tabular-nums">
                        {tabs}
                      </span>
                    ) : null}
                  </Button>
                )}
                {SpaceAgents === undefined ? null : <SpaceAgents space={space.id} />}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-48">
              <ContextMenuItem onSelect={() => setRenaming(space.id)}>
                <PencilIcon aria-hidden="true" />
                Rename
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={only}
                onSelect={() => change((spaces) => removeSpace(spaces, space.id))}
              >
                <XIcon aria-hidden="true" />
                Close space
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )
      })}
      <IconButton
        label="New space"
        tooltipSide="top"
        onClick={() => {
          const id = crypto.randomUUID()
          change((spaces) => addSpace(spaces, id, nextName(spaces.spaces)))
          setRenaming(id)
        }}
      >
        <PlusIcon aria-hidden="true" />
      </IconButton>
    </nav>
  )
}

/** A space's name, typed in place: Enter or leaving the field keeps it,
 *  Escape leaves it as it was. */
function SpaceNameField({
  name,
  onDone,
}: {
  name: string
  /** The name typed, or null when it was left as it was. */
  onDone: (name: string | null) => void
}) {
  const done = useRef(false)
  const finish = (value: string | null) => {
    if (done.current) return
    done.current = true
    const typed = value?.trim() ?? ''
    onDone(typed === '' || typed === name ? null : typed)
  }
  return (
    <div className="w-32 px-1">
      <Input
        autoFocus
        defaultValue={name}
        aria-label={`Name of ${name}`}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') finish(event.currentTarget.value)
          else if (event.key === 'Escape') finish(null)
        }}
        onBlur={(event) => finish(event.currentTarget.value)}
      />
    </div>
  )
}
