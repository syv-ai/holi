import type { ItemInstance } from '@headless-tree/core'
import type { VaultSnapshot } from '@holi/shared'
import { isHoliLinkable, keptInVaultPath } from '@holi/shared'

import type { MenuAction } from '@/composites/menu-actions'
import type { TreeItemData } from '@/lib/tree-data'
import { fileManagerName } from '@/lib/platform'
import { parentOf } from '@/lib/tree-paths'
import { startSessionLabel } from '@/state/agents-slots'
import type { ActiveDialog } from '@/state/dialogs'
import { NOTE_ACTIONS } from '@/state/document-runs'
import type { ClaimCreate, PathClaim } from '@/state/plugin-types'

export type FileCreate = ClaimCreate & { entry?: string }

export function rowActions({
  item,
  dirs,
  remote,
  vaultApp,
  heldBack,
  session,
  pluginActions,
  on,
}: {
  item: ItemInstance<TreeItemData>
  dirs: readonly string[]
  remote: string | null
  vaultApp: (id: string) => boolean
  heldBack: boolean
  session: number
  pluginActions: MenuAction[]
  on: {
    openBeside: (id: string) => void
    startSession: (id: string) => void
    reveal: (id: string) => void
    copyPath: (id: string, form: 'relative' | 'absolute') => void
    copyLink: (id: string) => void
    rename: (id: string) => void
    shift: (id: string, by: -1 | 1) => void
    moveTo: (id: string, dest: string) => void
    remove: (id: string) => void
    createVaultApp: (id: string) => void
    commitAnyway: (id: string) => void
    keepLocal: (id: string) => void
    share: (id: string) => void
    markRead?: (id: string) => void
  }
}): MenuAction[] {
  const id = item.getId()
  const siblings =
    item
      .getParent()
      ?.getChildren()
      .map((child) => child.getId()) ?? []
  const index = siblings.indexOf(id)
  const here = parentOf(id)
  const destinations = ['', ...dirs].filter(
    (dir) => dir !== here && dir !== id && !dir.startsWith(`${id}/`),
  )
  const openable = !item.isFolder()
  const linkable = remote !== null && isHoliLinkable(id)
  const note = openable && /\.md$/i.test(id)
  const keepable =
    remote !== null && item.getItemData()?.isFolder !== true && keptInVaultPath(id) !== null
  const { copyLink, createVaultApp } = NOTE_ACTIONS
  return [
    ...(heldBack
      ? ([
          {
            kind: 'item',
            label: 'Commit anyway',
            run: () => on.commitAnyway(id),
          },
          {
            kind: 'item',
            label: 'Keep local',
            run: () => on.keepLocal(id),
          },
          { kind: 'separator' },
        ] satisfies MenuAction[])
      : []),
    ...(openable
      ? ([
          {
            kind: 'item',
            label: 'Open in split view',
            run: () => on.openBeside(id),
          },
          { kind: 'separator' },
          ...(note
            ? ([
                {
                  kind: 'item',
                  label: createVaultApp.label,
                  disabled: !vaultApp(id),
                  run: () => on.createVaultApp(id),
                },
                { kind: 'separator' },
              ] satisfies MenuAction[])
            : []),
        ] satisfies MenuAction[])
      : []),
    ...(session > 0
      ? ([
          { kind: 'item', label: startSessionLabel(session), run: () => on.startSession(id) },
          { kind: 'separator' },
        ] satisfies MenuAction[])
      : []),
    {
      kind: 'item',
      label: `Open in ${fileManagerName()}`,
      run: () => on.reveal(id),
    },
    {
      kind: 'item',
      label: 'Copy relative path',
      shortcut: '⌥⇧⌘C',
      run: () => on.copyPath(id, 'relative'),
    },
    {
      kind: 'item',
      label: 'Copy absolute path',
      shortcut: '⌥⌘C',
      run: () => on.copyPath(id, 'absolute'),
    },
    ...(linkable
      ? ([
          {
            kind: 'item',
            label: copyLink.label,
            run: () => on.copyLink(id),
          },
        ] satisfies MenuAction[])
      : []),
    ...(on.markRead === undefined
      ? []
      : ([
          { kind: 'item', label: 'Mark as read', run: () => on.markRead?.(id) },
          { kind: 'separator' },
        ] satisfies MenuAction[])),
    ...(keepable
      ? ([
          {
            kind: 'item',
            label: 'Share with the vault',
            run: () => on.share(id),
          },
        ] satisfies MenuAction[])
      : []),
    {
      kind: 'item',
      label: 'Rename',
      shortcut: 'F2',
      run: () => on.rename(id),
    },
    {
      kind: 'item',
      label: 'Move up',
      disabled: index <= 0,
      run: () => on.shift(id, -1),
    },
    {
      kind: 'item',
      label: 'Move down',
      disabled: index < 0 || index >= siblings.length - 1,
      run: () => on.shift(id, 1),
    },
    {
      kind: 'sub',
      label: 'Move to',
      items: destinations.map((dest) => ({
        kind: 'item',
        label: dest === '' ? 'Vault root' : dest,
        run: () => on.moveTo(id, dest),
      })),
    },
    ...pluginActions,
    { kind: 'separator' },
    {
      kind: 'item',
      label: 'Delete',
      destructive: true,
      run: () => on.remove(id),
    },
    { kind: 'separator' },
  ]
}

export function pluginRowActions({
  id,
  remote,
  claims,
  snapshot,
  openDialog,
}: {
  id: string
  remote: string | null
  claims: readonly PathClaim[]
  snapshot: VaultSnapshot
  openDialog: (dialog: ActiveDialog) => void
}): MenuAction[] {
  if (remote === null) return []
  const items = claims
    .filter((claim) => claim.match(id))
    .flatMap((claim) => claim.rowMenu ?? [])
    .filter((item) => item.when?.(id, snapshot) ?? true)
  if (items.length === 0) return []
  return [
    { kind: 'separator' },
    ...items.map((item): MenuAction => ({
      kind: 'item',
      label: item.label,
      run: () => item.run({ remote, path: id, openDialog }),
    })),
  ]
}

export function newActions({
  creates,
  remote,
  on,
}: {
  creates: readonly FileCreate[]
  remote: string | null
  on: {
    newNote: () => void
    newFolder: () => void
    make: (create: FileCreate) => void
    newApp?: () => void
  }
}): MenuAction[] {
  return [
    {
      kind: 'item',
      label: 'New document',
      run: on.newNote,
    },
    {
      kind: 'item',
      label: 'New folder',
      run: on.newFolder,
    },
    ...creates.map((create): MenuAction => ({
      kind: 'item',
      label: create.label,
      disabled: remote === null,
      run: () => on.make(create),
    })),
    ...(on.newApp === undefined
      ? []
      : [{ kind: 'item' as const, label: 'New app…', run: on.newApp }]),
  ]
}

export function viewActions({
  showTasks,
  showHidden,
  on,
}: {
  showTasks: boolean
  showHidden: boolean
  on: {
    toggleTasks: () => void
    toggleHidden: () => void
    collapseAll: () => void
  }
}): MenuAction[] {
  return [
    { kind: 'check', label: 'Show task files', checked: showTasks, toggle: on.toggleTasks },
    { kind: 'check', label: 'Show hidden files', checked: showHidden, toggle: on.toggleHidden },
    { kind: 'separator' },
    { kind: 'item', label: 'Collapse all', run: on.collapseAll },
  ]
}
