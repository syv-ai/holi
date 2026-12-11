import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from 'react'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import {
  dragAndDropFeature,
  expandAllFeature,
  hotkeysCoreFeature,
  renamingFeature,
  selectionFeature,
  syncDataLoaderFeature,
  type DragTarget,
  type ItemInstance,
} from '@headless-tree/core'
import { useTree } from '@headless-tree/react'
import { toast } from 'sonner'
import {
  GITKEEP,
  holiWebLink,
  isSecretPath,
  TASKS_CLAIM,
  unreadFolders,
  vaultPathIndex,
} from '@holi/shared'
import { cn } from '@/lib/cn'

import { ConfirmDialog } from '@/composites/confirm-dialog'
import { ContextMenuActions, DropdownMenuActions, type MenuAction } from '@/composites/menu-actions'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { ErrorState } from '@/composites/empty-state'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenuSkeleton,
  useSidebar,
} from '@/components/ui/sidebar'
import { useRequest } from '@/hooks/use-request'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { useVimField } from '@/hooks/use-vim-field'
import { Tree, TreeDragLine, TreeItem, TreeItemLabel } from '@/components/ui/tree'
import { folderDocumentAt } from '@/state/folder-documents'
import { revealInFilesRequestAtom } from '@/state/reveal-in-files'
import { buildTreeData, ROOT_ID, type TreeItemData } from '@/lib/tree-data'
import { planMoveFolders, planMoveInto, planRenameFolder, type Move } from '@/lib/tree-actions'
import {
  basename,
  isWindowsPath,
  joinPath,
  parentOf,
  sourceInside,
  sourceName,
} from '@/lib/tree-paths'
import { canMoveInto } from '@/lib/tree-view'
import { trpc } from '@/lib/trpc'
import { setSubscriptionAtom } from '@/state/subscriptions'
import { useTabDrag } from '@/features/shell/use-tab-drag'
import { openingBeside } from '@/state/alt-open'
import { canStartConversationAtom, startSessionWithFilesAtom } from '@/state/agents-slots'
import { openDialogAtom } from '@/state/dialogs'
import { startVaultAppAtom, vaultAppOfferAtom } from '@/state/document-runs'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { closeTabsWhere } from '@/state/shell-workspace'
import { parseTabKey, tabKey, tabPath, CATCH_UP_KEY } from '@/state/tab-descriptor'
import { shellTabForPathAtom } from '@/state/surfaces'
import { claimsAtom, folderClaimsAtom } from '@/state/plugins'
import { setTreeOrderAtom, treeOrderAtom } from '@/state/tree-order'
import { markReadAtom, unreadAtom, unreadErrorAtom, invalidateUnread } from '@/state/unread'
import {
  createFolderAtom,
  createNoteAtom,
  activeRemoteAtom,
  vaultNavigationKeyAtom,
  deleteManyAtom,
  heldBackAtom,
  ignoredPathsAtom,
  importFilesAtom,
  loadSnapshotAtom,
  keepInVaultAtom,
  moveNotesAtom,
  resolveHeldBackAtom,
  snapshotAtom,
  snapshotLoadedAtom,
  retryVaultOpenAtom,
  vaultOpenFailureAtom,
  vaultsAtom,
} from '@/state/vaults'
import {
  BellIcon,
  BellDotIcon,
  BellRingIcon,
  EllipsisIcon,
  PlusIcon,
  SearchIcon,
} from 'lucide-react'
import { AskNameDialog } from './ask-name-dialog'
import {
  newActions,
  pluginRowActions,
  rowActions,
  viewActions,
  type FileCreate,
} from './file-menu-actions'
import { displayName, FileGlyph, HeldBackMark, RowHover } from './file-row'
import { attempt, freeName, useFiles } from './use-files'

const INDENT = 16

/**
 * The vault's files as a ReUI tree. Drag a row to reorder it among its
 * siblings (kept per machine, `state/tree-order.ts`) or into another folder
 * (a move that rewrites links); drop files from Finder anywhere on it to copy
 * them in. Right-click, or the ⋯ beside +, for the menu.
 */
export function FilesSection({
  activeId,
  onOpen,
  onMoved,
  onOpenSearch,
}: {
  activeId: string | null
  onOpen: (path: string) => void
  onOpenSearch: () => void
  /** Moved files, so their open tabs follow them. */
  onMoved: (moves: Move[]) => void
}) {
  const files = useFiles()
  const navigation = useAtomValue(vaultNavigationKeyAtom)
  const renameVim = useVimField('file-rename')
  const store = useStore()
  const mounted = useRef(true)
  const loaded = useAtomValue(snapshotLoadedAtom)
  const openFailure = useAtomValue(vaultOpenFailureAtom)
  const openFailed = openFailure !== null
  const retryVaultOpen = useSetAtom(retryVaultOpenAtom)
  const order = useAtomValue(treeOrderAtom)
  const setOrder = useSetAtom(setTreeOrderAtom)
  const subscriptionRequest = useRef(0)
  const activationEpoch = useRef(0)
  const [subscriptionData, setSubscriptionData] = useState<{
    remote: string
    scopes: { path: string; explicit: boolean; coveredBy: string | null; baseline: string | null }[]
    error: string | null
    pending: string | null
    loading: boolean
  } | null>(null)
  const folderClaims = useAtomValue(folderClaimsAtom)
  const claims = useAtomValue(claimsAtom)
  const snapshot = useAtomValue(snapshotAtom)
  const ignored = useAtomValue(ignoredPathsAtom)
  const heldBack = useAtomValue(heldBackAtom)
  const resolveHeldBack = useSetAtom(resolveHeldBackAtom)
  /** Each held-back file, and every folder above one, with the files it
   *  holds: a closed folder carries their warning. */
  const heldUnder = useMemo(() => {
    const under = new Map<string, typeof heldBack>()
    for (const file of heldBack) {
      let path = file.path
      for (;;) {
        under.set(path, [...(under.get(path) ?? []), file])
        if (!path.includes('/')) break
        path = parentOf(path)
      }
    }
    return under
  }, [heldBack])
  const unread = useAtomValue(unreadAtom)
  const unreadError = useAtomValue(unreadErrorAtom)
  const markRead = useSetAtom(markReadAtom)
  /** Every folder above an unread file the tree shows: a closed one is bold
   *  too, and never for a file it hides (a dotfile, a task file). */
  const unreadUnder = useMemo(
    () => unreadFolders(files.paths.filter((path) => unread.has(path))),
    [files.paths, unread],
  )
  const openDialog = useSetAtom(openDialogAtom)
  const vaultAppOffer = useAtomValue(vaultAppOfferAtom)
  const startVaultApp = useSetAtom(startVaultAppAtom)
  const canStartSession = useAtomValue(canStartConversationAtom)
  const startSession = useSetAtom(startSessionWithFilesAtom)
  const openTab = useSetAtom(openTabAtom)
  /** The tab a row opens as: a plugin's folder document (a deck) is its
   *  surface, so the row, its drag and its highlight all go by that. */
  const tabForPath = useAtomValue(shellTabForPathAtom)
  /** What plugins make from the New menu, with the folder document each
   *  one's entry belongs to: a new app opens as the app, not its `index.html`. */
  const creates = claims.flatMap((claim) =>
    claim.create === undefined ? [] : [{ ...claim.create, entry: claim.folder?.entry }],
  )
  /** What a web address dropped from a browser is saved as: a link. */
  const urlCreate = creates.find((create) => create.fromUrl === true)
  /** A row's hover card, from the first claim on its path that draws one. */
  const hoverOf = (path: string) =>
    claims.find((claim) => claim.hover !== undefined && claim.match(path))?.hover
  /** A New menu item asking for its name first (a link's address), and
   *  the folder it goes in, while its dialog is open. */
  const [asking, setAsking] = useState<{
    create: FileCreate
    parent: string
  } | null>(null)
  const vaults = useAtomValue(vaultsAtom)
  const createNote = useSetAtom(createNoteAtom)
  const createFolder = useSetAtom(createFolderAtom)
  const moveNotes = useSetAtom(moveNotesAtom)
  const keepInVault = useSetAtom(keepInVaultAtom)
  const deleteMany = useSetAtom(deleteManyAtom)
  const setWorkspace = useSetAtom(shellWorkspaceAtom)
  const importFiles = useSetAtom(importFilesAtom)
  const loadSnapshot = useSetAtom(loadSnapshotAtom)
  /** The row a menu's Delete is asking about, until it is confirmed. */
  const [deleting, setDeleting] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  /** The row the context menu was opened on, or null for the empty space. */
  const [menuTarget, setMenuTarget] = useState<string | null>(null)
  /** Set by a menu's Rename; the field opens once the menu has closed, so
   *  the menu handing focus back does not take it from the field. */
  const renameNext = useRef<string | null>(null)
  /** Set by a New item that opens a name field once it lands: the menu
   *  closing leaves focus alone, so it cannot take it from the field. */
  const namingNext = useRef(false)
  /** An asking New item waits until its menu has released focus before the
   *  dialog mounts; otherwise the closing menu can select text in its field. */
  const askingNext = useRef<{ create: FileCreate; parent: string } | null>(null)
  /** Rows that just landed (made, moved, renamed, dropped in, revealed): they
   *  rise in once, so the eye finds where they went. */
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set())
  /** The rows that landed last, waiting for the tree to show one: then they
   *  are selected and the first shown is focused and scrolled into view, its
   *  name field open when `name` is set (a row just made as Untitled).
   *  `snapshot` is the one current when they landed: once a newer one still
   *  shows none of them (a dotfile while hidden files are off), they are
   *  dropped rather than shown whenever they next appear. */
  const [landing, setLanding] = useState<{
    paths: string[]
    directory?: boolean
    navigation: string
    name: boolean
    remote: string | null
  } | null>(null)
  /** Every row the tree makes, moves or is asked to show lands here, the one
   *  place a row is brought into view. */
  const land = (paths: string[], { name = false, directory = false } = {}) => {
    if (paths.length === 0 || !stillCurrent(files.remote)) return
    setArrived((current) => new Set([...current, ...paths]))
    setLanding({
      paths,
      name,
      directory,
      remote: files.remote,
      navigation: store.get(vaultNavigationKeyAtom),
    })
  }
  const stillCurrent = useCallback(
    (remote: string | null) =>
      mounted.current && remote !== null && store.get(activeRemoteAtom) === remote,
    [store],
  )

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const loadSubscriptions = useCallback(
    async (remote: string, clearPending = false) => {
      const request = ++subscriptionRequest.current
      const epoch = activationEpoch.current
      setSubscriptionData((current) => ({
        remote,
        scopes: current?.remote === remote ? current.scopes : [],
        error: null,
        pending: current?.remote === remote ? current.pending : null,
        loading: current?.remote === remote ? current.loading || current.error !== null : true,
      }))
      const currentRequest = () =>
        request === subscriptionRequest.current &&
        epoch === activationEpoch.current &&
        stillCurrent(remote)
      try {
        const scopes = await trpc.subscriptions.list.query({
          remote,
          paths: JSON.stringify(
            ['', ...files.dirs, ...files.paths].filter((path) => !isSecretPath(path)),
          ),
        })
        if (!currentRequest()) return
        setSubscriptionData((current) => ({
          remote,
          scopes,
          error: null,
          pending: clearPending ? null : current?.remote === remote ? current.pending : null,
          loading: false,
        }))
      } catch (error) {
        if (!currentRequest()) return
        setSubscriptionData((current) => ({
          remote,
          scopes: current?.remote === remote ? current.scopes : [],
          error: error instanceof Error ? error.message : 'Could not load subscriptions.',
          pending: clearPending ? null : current?.remote === remote ? current.pending : null,
          loading: false,
        }))
      }
    },
    [files.dirs, files.paths, stillCurrent],
  )

  useEffect(() => {
    activationEpoch.current += 1
    subscriptionRequest.current += 1
    setSubscriptionData((current) => (current === null ? null : { ...current, pending: null }))
  }, [files.remote])

  useEffect(() => {
    if (files.remote === null) {
      setSubscriptionData(null)
      return
    }
    // Main answers only for a vault it has open. After a failed open the
    // region says so instead, and a request already out may not answer.
    if (openFailed) {
      subscriptionRequest.current += 1
      setSubscriptionData(null)
      return
    }
    // Before the first snapshot there is nothing to ask about.
    if (!loaded) return
    void loadSubscriptions(files.remote)
  }, [files.remote, loaded, openFailed, loadSubscriptions])

  const setSubscription = useSetAtom(setSubscriptionAtom)

  async function toggleSubscription(path: string) {
    subscriptionRequest.current += 1
    const epoch = activationEpoch.current
    const remote = files.remote
    if (remote === null || subscriptionData?.remote !== remote) return
    setSubscriptionData((current) =>
      current === null ? current : { ...current, pending: path, error: null },
    )
    try {
      const scope = subscriptionData.scopes.find((entry) => entry.path === path)
      await setSubscription({ remote, path, enabled: scope?.explicit !== true })
      if (epoch !== activationEpoch.current || !stillCurrent(remote)) return
      setSubscriptionData((current) =>
        current?.remote === remote && current.pending === path
          ? { ...current, pending: null }
          : current,
      )
      await loadSubscriptions(remote)
    } catch (error) {
      if (epoch !== activationEpoch.current || !stillCurrent(remote)) return
      setSubscriptionData((current) =>
        current?.remote === remote && current.pending === path
          ? {
              ...current,
              pending: null,
              error: error instanceof Error ? error.message : 'Could not save the subscription.',
            }
          : current,
      )
    }
  }

  // A plugin's folder document (a deck) opens as its surface, and its chevron
  // shows the files inside; an app's bundle is one document and only opens.
  const { data, browsable } = useMemo(() => {
    const browsable = new Set<string>()
    const data = buildTreeData(
      files.paths,
      files.dirs,
      (folder, has) => {
        const doc = folderDocumentAt(folderClaims, folder, has)
        if (
          doc !== null &&
          (doc.folder.surface !== 'app' ||
            folder === files.revealedDirectory ||
            files.revealedDirectory?.startsWith(`${folder}/`))
        )
          browsable.add(folder)
        return doc !== null
      },
      order,
    )
    return { data, browsable }
  }, [files.paths, files.dirs, files.revealedDirectory, folderClaims, order])

  const folderOf = (item: ItemInstance<TreeItemData>) =>
    item.getId() === ROOT_ID ? '' : item.getId()

  async function move(moves: Move[], folders: Move[] = []) {
    const remote = files.remote
    await moveNotes({ moves, folders })
    if (stillCurrent(remote)) onMoved(moves)
  }

  /** Move `sources` into `dest`; the paths they land at, for the caller to land. */
  async function moveInto(sources: string[], dest: string): Promise<string[]> {
    const remote = files.remote
    if (remote === null || !canMoveInto(sources, dest)) return []
    const dirs = await trpc.notes.directories.query({
      remote,
      paths: sources,
    })
    if (!stillCurrent(remote)) return []
    const moves = planMoveInto(files.allPaths, sources, dest)
    const folders = planMoveFolders(dirs, sources, dest)
    if (moves.length === 0 && folders.length === 0) return []
    await move(moves, folders)
    return sources.map((source) => joinPath(dest, basename(source)))
  }

  /** Rows from this vault move; anything else is copied in from outside. */
  async function dropPaths(sources: string[], dest: string) {
    const root = vaults.find((vault) => vault.remote === files.remote)?.path
    const inside: string[] = []
    const outside: string[] = []
    // Files and folders as the vault spells them, read the way the dropped OS does.
    const index = vaultPathIndex(files.taken, sources.some(isWindowsPath) ? 'win32' : 'posix')
    for (const source of sources) {
      const rel = root ? sourceInside(root, source, index) : null
      if (rel === null) outside.push(source)
      else inside.push(rel)
    }
    const moved = inside.length > 0 ? await moveInto(inside, dest) : []
    const copied: string[] = []
    if (outside.length > 0) {
      const skipped = await importFiles(outside, dest)
      for (const { name, reason } of skipped) toast.error(`${name}: ${reason}`)
      const took = new Set(skipped.map((skip) => skip.name))
      for (const source of outside) {
        if (!took.has(sourceName(source))) copied.push(joinPath(dest, sourceName(source)))
      }
    }
    land([...moved, ...copied])
  }

  /** A new name in the same folder: a file moves, a folder moves what it
   *  holds. Either way links are rewritten and open tabs follow. */
  async function rename(item: ItemInstance<TreeItemData>, value: string) {
    const from = item.getId()
    const name = value.trim()
    if (name === '' || name === basename(from)) return
    if (name.includes('/')) {
      toast.error('Use a name without “/”.')
      return
    }
    const to = joinPath(parentOf(from), name)
    if (files.taken.has(to)) {
      toast.error(`“${name}” already exists in this folder. Choose another name.`)
      return
    }
    // The row keeps its place in a hand-made order, and a folder keeps its own.
    const parent = parentOf(from)
    const siblings = order[parent]
    if (siblings?.includes(from)) {
      setOrder(
        parent,
        siblings.map((id) => (id === from ? to : id)),
      )
    }
    const inside = order[from]
    if (inside) {
      setOrder(
        to,
        inside.map((id) => joinPath(to, id.slice(from.length + 1))),
      )
    }
    if (item.getItemData()?.isFolder !== true) {
      await move([{ from, to }])
    } else {
      const { moves } = planRenameFolder(files.allPaths, from, name)
      // An empty folder holds only its keep file.
      await move(
        moves.length > 0 ? moves : [{ from: `${from}/${GITKEEP}`, to: `${to}/${GITKEEP}` }],
      )
    }
    land([to])
  }

  async function onDrop(items: ItemInstance<TreeItemData>[], target: DragTarget<TreeItemData>) {
    const dest = folderOf(target.item)
    const sources = items.map((item) => item.getId())
    const moving = sources.filter((source) => parentOf(source) !== dest)
    const moved = moving.length > 0 ? await moveInto(moving, dest) : []
    // Between two rows: the rows land there in the folder's order.
    if ('insertionIndex' in target) {
      const landed = sources.map((source) => joinPath(dest, basename(source)))
      const siblings = target.item
        .getChildren()
        .map((child) => child.getId())
        .filter((id) => !sources.includes(id))
      siblings.splice(target.insertionIndex, 0, ...landed)
      setOrder(dest, siblings)
      land(landed)
    } else land(moved)
  }

  // A file's row drags as its tab too, beside the tree's own move.
  const tabDrag = useTabDrag()
  const handledFolderDocumentClick = useRef<string | null>(null)
  const tree = useTree<TreeItemData>({
    rootItemId: ROOT_ID,
    indent: INDENT,
    getItemName: (item) => item.getItemData()?.name ?? '',
    // An app's bundle is one document: it opens rather than expands. A deck
    // expands too, from its chevron (`onLabelClick`).
    isItemFolder: (item) =>
      item.getItemData()?.isFolder === true &&
      (item.getItemData()?.isDocument !== true || browsable.has(item.getId())),
    dataLoader: {
      getItem: (id) =>
        data[id] ?? {
          name: '',
          isFolder: false,
          isDocument: false,
          children: [],
        },
      getChildren: (id) => data[id]?.children ?? [],
    },
    onPrimaryAction: (item) => {
      const path = item.getId()
      if (handledFolderDocumentClick.current === path) {
        handledFolderDocumentClick.current = null
        return
      }
      if (!item.isFolder() || browsable.has(path)) onOpen(path)
    },
    canRename: (item) => item.getId() !== ROOT_ID,
    onRename: (item, value) =>
      void attempt(`rename “${item.getItemName()}”`, () => rename(item, value)),
    canReorder: true,
    onDrop: (items, target) => void attempt('move the files', () => onDrop(items, target)),
    canDropForeignDragObject: (dataTransfer) =>
      dataTransfer.types.includes('Files') ||
      (urlCreate !== undefined && dataTransfer.types.includes('text/uri-list')),
    onDropForeignDragObject: (dataTransfer, target) => {
      const url = droppedUrl(dataTransfer)
      if (url !== null) return dropUrl(url, folderOf(target.item))
      void attempt('add the files', () =>
        dropPaths(
          [...dataTransfer.files].map((file) => window.holi.pathForFile(file)),
          folderOf(target.item),
        ),
      )
    },
    features: [
      syncDataLoaderFeature,
      selectionFeature,
      hotkeysCoreFeature,
      dragAndDropFeature,
      expandAllFeature,
      renamingFeature,
    ],
  })

  // The snapshot is the source; a watcher tick replaces it, and the tree
  // re-reads its items.
  useEffect(() => {
    tree.rebuildTree()
  }, [data, tree])

  // Rows that landed: once the tree shows one, open its folders, select the
  // rows shown, and focus and scroll to the first (headless-tree's `scrollTo`
  // waits for the row to be drawn). Nothing here reads what the rebuild above
  // computes: expanding, selecting and focusing go by id.
  useEffect(() => {
    if (landing === null) return
    if (
      landing.remote !== files.remote ||
      (landing.directory === true && landing.navigation !== navigation) ||
      !stillCurrent(landing.remote)
    ) {
      setLanding(null)
      return
    }
    const shown = landing.paths.filter((landed) => data[landed] !== undefined)
    const path = shown[0]
    if (path === undefined) {
      const present = new Set([
        ...snapshot.docs.map((doc) => doc.path),
        ...snapshot.files.map((file) => file.path),
        ...Object.values(snapshot.claimed).flatMap((set) => [
          ...set.items.map((item) => item.path),
          ...set.broken.map((item) => item.path),
        ]),
        ...snapshot.dirs,
      ])
      const taskPaths = new Set([
        ...(snapshot.claimed[TASKS_CLAIM]?.items.map((item) => item.path) ?? []),
        ...(snapshot.claimed[TASKS_CLAIM]?.broken.map((item) => item.path) ?? []),
      ])
      if (
        landing.paths.every(
          (landed) =>
            present.has(landed) &&
            ((taskPaths.has(landed) && !files.showTasks) ||
              (!files.showHidden && landed.split('/').some((part) => part.startsWith('.')))),
        )
      ) {
        setLanding(null)
      }
      return
    }
    setLanding(null)
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const folder = tree.getItemInstance(parts.slice(0, i).join('/'))
      if (!folder.isExpanded()) folder.expand()
    }
    const item = tree.getItemInstance(path)
    if (landing.directory && item.isFolder() && !item.isExpanded()) item.expand()
    tree.setSelectedItems(shown)
    item.setFocused()
    void item.scrollTo({ block: 'nearest' }).then(() => {
      if (
        landing.directory &&
        stillCurrent(landing.remote) &&
        store.get(vaultNavigationKeyAtom) === landing.navigation &&
        tree.getFocusedItem()?.getId() === path
      )
        item.getElement()?.focus({ preventScroll: true })
    })
    if (landing.name) item.startRenaming()
  }, [
    data,
    files.remote,
    files.showHidden,
    files.showTasks,
    landing,
    navigation,
    snapshot,
    stillCurrent,
    store,
    tree,
  ])

  // Reveal in Files (an app's card). The tree may mount with the request
  // already made (the sidebar was on Agents), so it catches up; a row the
  // tree does not have yet keeps the request waiting.
  useRequest(
    revealInFilesRequestAtom,
    ({ path, directory, remote, navigation: requestedNavigation }) => {
      if (requestedNavigation !== undefined && requestedNavigation !== navigation) return
      if (remote != null && remote !== files.remote) return false
      if (directory) files.revealHidden(path)
      // Folder documents (notably app bundles) are document rows, but a
      // directory reveal still browses their contents rather than opening them.
      if (data[path] === undefined || (directory && !snapshot.dirs.includes(path))) return false
      land([path], { directory: directory === true })
    },
    { catchUp: true },
  )

  /** ⌘-, ⌃- or ⌥-click opens the row beside what is in front. A deck's row:
   *  its chevron expands it, the rest opens it, where the tree's own press
   *  would do both. */
  function onLabelClick(item: ItemInstance<TreeItemData>, event: MouseEvent<HTMLElement>) {
    const path = item.getId()
    const openable = !item.isFolder() || browsable.has(path)
    const beside = !event.shiftKey && (event.metaKey || event.ctrlKey || event.altKey)
    if (openable && beside) {
      // Headless-tree treats Ctrl/Meta as selection-only clicks. Treat Option
      // the same way so its own handler keeps selection and focus without
      // toggling this folder.
      if (event.altKey) event.ctrlKey = true
      if (item.isFolder()) handledFolderDocumentClick.current = path
      // Spent here, so the tree's own open that follows is a plain one and
      // finds the view where this put it.
      if (event.altKey) openingBeside()
      event.preventDefault()
      // Its own modified-click handler selects the row and sets the range
      // anchor. Start empty so it selects rather than toggling the row off.
      tree.setSelectedItems([])
      item.setFocused()
      tree.updateDomFocus()
      // A view is open once: the file in front has no pane to move to, and
      // a split of it would put a New tab beside it instead.
      const tab = tabForPath(path)
      if (tabKey(tab) !== activeId) openTab(tab, { beside: true })
      return
    }
    if (!browsable.has(path) || event.shiftKey || event.metaKey || event.ctrlKey) return
    event.stopPropagation()
    tree.setSelectedItems([item.getId()])
    item.setFocused()
    const chevron = event.currentTarget.querySelector('svg')?.getBoundingClientRect()
    if (chevron !== undefined && event.clientX <= chevron.right) {
      if (item.isExpanded()) item.collapse()
      else item.expand()
    } else onOpen(item.getId())
  }

  // The tree's own F2 renames its focused row; this one renames the selected
  // row from anywhere else, while the sidebar is open to show the field.
  const { open: sidebarOpen } = useSidebar()
  /** What a key acts on: the focused row while the tree has focus, else the
   *  row selected in it. */
  const keyedRow = (): string | null => {
    const inTree = tree.getElement()?.contains(document.activeElement) === true
    const id = (inTree ? tree.getFocusedItem() : tree.getSelectedItems()[0])?.getId()
    return id === undefined || id === ROOT_ID ? null : id
  }
  const copyKeyed = (form: 'relative' | 'absolute') => () => {
    const id = keyedRow()
    if (id !== null) copyPath(id, form)
  }
  useShortcutHandlers({
    'files.collapseAll': () => tree.collapseAll(),
    'files.copyPath': sidebarOpen ? copyKeyed('absolute') : undefined,
    'files.copyRelativePath': sidebarOpen ? copyKeyed('relative') : undefined,
    'files.rename': sidebarOpen
      ? () => {
          if (tree.getElement()?.contains(document.activeElement)) return
          const item = tree.getSelectedItems()[0]
          if (item && item.getId() !== ROOT_ID) item.startRenaming()
        }
      : undefined,
  })

  /** Make what a New menu item makes, named `name` in `parent`, and open
   *  it: a folder document as itself, not its entry file. `untitled` opens
   *  its name field, so typing names it. Throws the plugin's refusal. */
  async function made(
    create: FileCreate,
    parent: string,
    name: string,
    { untitled = false } = {},
  ): Promise<boolean> {
    const remote = files.remote
    if (remote === null) return false
    const path = await create.run({ remote, parent, name })
    if (!path || !stillCurrent(remote)) return false
    // What the plugin made is opened from a scan that has it: the watcher's
    // may come later, and a folder document opened before it would be taken
    // for a file that is not there.
    await loadSnapshot()
    if (!stillCurrent(remote)) return false
    const suffix = create.entry === undefined ? null : `/${create.entry}`
    const opened = suffix !== null && path.endsWith(suffix) ? path.slice(0, -suffix.length) : path
    land([opened], { name: untitled })
    onOpen(opened)
    return true
  }

  /** The web address a browser's drag carries, if that is all it carries. */
  function droppedUrl(data: DataTransfer): string | null {
    if (urlCreate === undefined || data.files.length > 0) return null
    const listed = data
      .getData('text/uri-list')
      .split(/\r?\n/)
      .find((line) => line !== '' && !line.startsWith('#'))
    const url = (listed ?? data.getData('text/plain')).trim()
    return /^https?:\/\//i.test(url) ? url : null
  }

  /** A web address dropped from a browser, saved as a link in `parent`. */
  function dropUrl(url: string, parent: string) {
    if (urlCreate === undefined) return
    void attempt('save the link', async () => {
      await made(urlCreate, parent, url)
    })
  }

  /** Finder drops on the empty space below the rows land at the root, and a
   *  browser's address is saved there as a link. */
  function onAreaDrop(event: DragEvent) {
    setDropping(false)
    if (event.defaultPrevented) return
    const url = droppedUrl(event.dataTransfer)
    if (url !== null) {
      event.preventDefault()
      dropUrl(url, '')
      return
    }
    if (event.dataTransfer.files.length === 0) return
    event.preventDefault()
    const sources = [...event.dataTransfer.files].map((file) => window.holi.pathForFile(file))
    void attempt('add the files', () => dropPaths(sources, ''))
  }

  /** A new Untitled document in `parent`, opened; `name` opens its name
   *  field (the New menu's), where the empty tree's button only opens it. */
  async function newNote(parent: string, { name = false } = {}): Promise<boolean> {
    const path = joinPath(parent, freeName(files.taken, parent, 'Untitled', '.md'))
    const remote = files.remote
    if (remote === null) return false
    await createNote(path)
    if (!stillCurrent(remote)) return false
    land([path], { name })
    onOpen(path)
    return true
  }

  /** A New menu item that lands with its name field open. The menu closing
   *  leaves focus for that field, so when nothing lands (a failure, a
   *  plugin's refusal) focus goes back to the tree instead of the page. */
  function naming(what: string, action: () => Promise<boolean>) {
    namingNext.current = true
    void attempt(what, async () => {
      let landed = false
      try {
        landed = await action()
      } finally {
        if (!landed) tree.updateDomFocus()
      }
    })
  }

  /** Put a row's path on the clipboard: as the vault has it, or main's
   *  absolute one. */
  function copyPath(path: string, form: 'relative' | 'absolute') {
    const remote = files.remote
    if (form === 'relative') void copyText(path, 'Path copied', path)
    else if (remote !== null)
      void copyText(trpc.files.absolutePath.query({ remote, path }), 'Path copied', path)
  }

  /** Swap a row with its neighbour, as the folder's hand-made order. */
  function shift(id: string, by: -1 | 1) {
    const parent = tree.getItemInstance(id).getParent()
    if (!parent) return
    const siblings = parent.getChildren().map((child) => child.getId())
    const from = siblings.indexOf(id)
    const to = from + by
    if (from < 0 || to < 0 || to >= siblings.length) return
    siblings.splice(from, 1)
    siblings.splice(to, 0, id)
    setOrder(folderOf(parent), siblings)
    land([id])
  }

  /** What a session started from a row takes as its context: the whole
   *  selection when the row is part of it, else that row. */
  function sessionFiles(id: string) {
    const item = tree.getItemInstance(id)
    const rows = item.isSelected() ? tree.getSelectedItems() : [item]
    return rows.map((row) => ({ path: row.getId(), folder: snapshot.dirs.includes(row.getId()) }))
  }

  /** The actions on one row: what right-click on it, or ⋯ with it focused, offers. */
  function rowActionsOf(id: string): MenuAction[] {
    return rowActions({
      item: tree.getItemInstance(id),
      dirs: files.dirs,
      remote: files.remote,
      vaultApp: vaultAppOffer,
      heldBack: heldBack.some((file) => file.path === id),
      session: canStartSession ? sessionFiles(id).length : 0,
      pluginActions: pluginRowActions({
        id,
        remote: files.remote,
        claims,
        snapshot,
        openDialog,
      }),
      on: {
        openBeside: (path) => openTab(tabForPath(path), { beside: true }),
        startSession: (path) => void startSession(sessionFiles(path)),
        reveal: (path) => {
          const remote = files.remote
          if (remote !== null)
            void attempt(`show “${basename(path)}”`, async () => {
              await trpc.files.reveal.mutate({ remote, path })
            })
        },
        copyPath,
        copyLink: (path) => {
          if (files.remote !== null)
            void copyText(holiWebLink({ remote: files.remote, path }), 'Holi link copied', path)
        },
        rename: (path) => {
          renameNext.current = path
        },
        shift,
        moveTo: (path, dest) =>
          void attempt(`move “${basename(path)}”`, async () => land(await moveInto([path], dest))),
        remove: setDeleting,
        createVaultApp: (path) => {
          onOpen(path)
          void startVaultApp(path)
        },
        commitAnyway: (path) =>
          void attempt(`commit “${basename(path)}”`, () =>
            resolveHeldBack({ path, action: 'commit' }),
          ),
        keepLocal: (path) =>
          void attempt(`keep “${basename(path)}” local`, () =>
            resolveHeldBack({ path, action: 'keep' }),
          ),
        keepInVault: (path) => {
          const remote = files.remote
          if (remote !== null)
            void attempt(`keep “${basename(path)}” in the vault`, () => keepInVault(path, remote))
        },
        ...(Array.from(unread).some((path) => path === id || path.startsWith(`${id}/`))
          ? { markRead: (path: string) => void markRead(path) }
          : {}),
      },
    })
  }

  /** Put `text` on the clipboard: a path (an absolute one is main's to build,
   *  in the platform's separators), or a Holi link for a teammate to click. */
  async function copyText(text: string | Promise<string>, done: string, path: string) {
    try {
      await navigator.clipboard.writeText(await text)
      toast.success(done, { description: basename(path) })
    } catch {
      toast.error('Copy failed', {
        description: 'The clipboard could not be written.',
      })
    }
  }

  /** Delete a file, or a folder (an app's bundle too) with everything in it,
   *  and close the tabs that showed any of it. Git keeps what it was. */
  function remove(id: string) {
    const folder = snapshot.dirs.includes(id)
    const inside = (path: string) => path === id || path.startsWith(`${id}/`)
    void attempt(`delete “${basename(id)}”`, async () => {
      await deleteMany(
        folder ? { paths: files.allPaths.filter(inside), folders: [id] } : { paths: [id] },
      )
      setWorkspace((ws) =>
        closeTabsWhere(ws, (key) => {
          const tab = parseTabKey(key)
          // A folder document's tab (a deck) holds its path as the surface's id.
          const folderDoc =
            tab?.kind === 'surface' && folderClaims.some((c) => c.folder.surface === tab.surface)
          const path = tabPath(key) ?? (folderDoc ? (tab.id ?? null) : null)
          return path !== null && inside(path)
        }),
      )
    })
  }

  /** The folder a menu's New items make things in: the folder row it was
   *  opened on, the folder of the file row it was opened on, or the root. */
  function newParent(target: string | null): string {
    if (target === null || target === ROOT_ID) return ''
    const item = tree.getItemInstance(target)
    return item.isFolder() && !browsable.has(target) ? target : parentOf(target)
  }

  /** The New menu for a menu opened on `target` (null: nothing picked).
   *  Each item lands what it made with its name field open, except one that
   *  asked its name in a dialog first (a link's address, a task's title). */
  const newActionsOf = (target: string | null): MenuAction[] => {
    const parent = newParent(target)
    return newActions({
      creates,
      remote: files.remote,
      on: {
        newNote: () => naming('create a document', () => newNote(parent, { name: true })),
        newFolder: () =>
          naming('create the folder', async () => {
            const name = joinPath(parent, freeName(files.taken, parent, 'New folder'))
            await createFolder(name)
            land([name], { name: true })
            return true
          }),
        make: (create) => {
          if (create.asksName === true) askingNext.current = { create, parent }
          else
            naming(`make the ${create.label.toLowerCase()}`, () =>
              made(
                create,
                parent,
                freeName(files.taken, parent, 'Untitled', '.app').replace(/\.app$/, ''),
                { untitled: true },
              ),
            )
        },
      },
    })
  }

  /** The view switches below the New menu in the ⋯ and right-click menus. */
  const viewMenu = viewActions({
    showTasks: files.showTasks,
    showHidden: files.showHidden,
    on: {
      toggleTasks: files.toggleTasks,
      toggleHidden: files.toggleHidden,
      collapseAll: () => tree.collapseAll(),
    },
  })

  /** Transfer focus ownership only after the closing menu has finished its
   *  own focus handling: to a requested dialog, a New item's name field, or a
   *  renamed row. */
  function openRenameOnClose(event: Event) {
    const ask = askingNext.current
    if (ask !== null) {
      askingNext.current = null
      event.preventDefault()
      setAsking(ask)
      return
    }
    if (namingNext.current) {
      namingNext.current = false
      event.preventDefault()
      return
    }
    const id = renameNext.current
    if (id === null) return
    renameNext.current = null
    event.preventDefault()
    tree.getItemInstance(id).startRenaming()
  }

  const empty = (data[ROOT_ID]?.children.length ?? 0) === 0
  // Where the header's New items make things: beside the row picked in the
  // tree, never the first row headless-tree focuses by default. What acts on
  // a row itself is in that row's context menu only.
  const focused = empty ? null : (tree.getSelectedItems()[0] ?? null)
  const vaultScope =
    subscriptionData?.remote === files.remote
      ? subscriptionData.scopes.find((scope) => scope.path === '')
      : undefined
  const vaultSubscribed = vaultScope?.explicit === true
  const vaultTip = vaultSubscribed
    ? {
        title: 'Subscribed to this vault',
        body:
          vaultScope.baseline === null
            ? 'Tracking starts once Holi has recorded the current revision.'
            : 'Changes from unknown sources may appear here since you subscribed.',
      }
    : {
        title: 'Subscribe to this vault',
        body: 'Track changes from unknown sources from now on.',
      }

  return (
    <SidebarGroup className="min-h-0 flex-1">
      <div className="flex items-center">
        <SidebarGroupLabel variant="eyebrow">Files</SidebarGroupLabel>
        <div className="ms-auto flex items-center gap-1">
          {files.remote !== null && subscriptionData?.remote === files.remote ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <SidebarGroupAction
                  placement="inline"
                  aria-label={
                    vaultSubscribed
                      ? vaultScope.baseline === null
                        ? 'Unsubscribe this vault (starting revision pending)'
                        : 'Unsubscribe this vault'
                      : 'Subscribe this vault'
                  }
                  aria-pressed={vaultSubscribed}
                  disabled={subscriptionData.pending !== null || subscriptionData.loading}
                  onClick={() => void toggleSubscription('')}
                >
                  {vaultSubscribed ? (
                    <BellRingIcon aria-hidden="true" />
                  ) : (
                    <BellIcon aria-hidden="true" />
                  )}
                </SidebarGroupAction>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                title={vaultTip.title}
                body={vaultTip.body}
                aria-label={`${vaultTip.title}. ${vaultTip.body}`}
              />
            </Tooltip>
          ) : null}
          {/* What to add sits beside the menu, where the section's actions are,
              made where the ⋯ menu's New items make it. */}
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <SidebarGroupAction placement="inline">
                    <PlusIcon aria-hidden="true" />
                    <span className="sr-only">New</span>
                  </SidebarGroupAction>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">New</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={openRenameOnClose}>
              <DropdownMenuActions actions={newActionsOf(focused?.getId() ?? null)} />
            </DropdownMenuContent>
          </DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <SidebarGroupAction placement="inline" aria-label="Search" onClick={onOpenSearch}>
                <SearchIcon aria-hidden="true" />
              </SidebarGroupAction>
            </TooltipTrigger>
            <TooltipContent side="bottom">Search</TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarGroupAction placement="inline">
                <EllipsisIcon aria-hidden="true" />
                <span className="sr-only">More file actions</span>
              </SidebarGroupAction>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={openRenameOnClose}>
              <DropdownMenuActions
                actions={[
                  ...newActionsOf(focused?.getId() ?? null),
                  { kind: 'separator' },
                  ...viewMenu,
                  { kind: 'item', label: 'Catch up', run: () => onOpen(CATCH_UP_KEY) },
                  {
                    kind: 'item',
                    label: 'Mark all as read',
                    disabled: unread.size === 0,
                    run: () => void markRead(''),
                  },
                ]}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>{' '}
      {unreadError !== null ? (
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-destructive" role="status">
          <span className="min-w-0 flex-1">{unreadError}</span>
          <Button
            variant="quiet"
            size="xs"
            onClick={() => files.remote !== null && invalidateUnread(store, files.remote)}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {subscriptionData?.remote === files.remote &&
      subscriptionData.loading &&
      subscriptionData.scopes.length === 0 ? (
        <div className="px-2 py-1 type-caption" role="status">
          Loading subscriptions…
        </div>
      ) : null}
      {subscriptionData?.remote === files.remote && subscriptionData.error !== null ? (
        <div className="flex items-center gap-2 px-2 py-1 text-xs text-destructive" role="status">
          <span className="min-w-0 flex-1">{subscriptionData.error}</span>
          <Button
            variant="quiet"
            size="xs"
            onClick={() => files.remote !== null && void loadSubscriptions(files.remote)}
          >
            Retry
          </Button>
        </div>
      ) : null}
      <div className="relative flex min-h-24 flex-1 flex-col">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              data-dropping={dropping || undefined}
              onDragOver={(event) => {
                const types = event.dataTransfer.types
                if (
                  !types.includes('Files') &&
                  !(urlCreate !== undefined && types.includes('text/uri-list'))
                )
                  return
                event.preventDefault()
                setDropping(true)
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setDropping(false)
              }}
              onDrop={onAreaDrop}
              onContextMenu={(event) => {
                const row = (event.target as Element).closest('[data-slot=tree-item]')
                if (!row) setMenuTarget(null)
              }}
              // Rows fade out under either edge while there is more to
              // scroll that way (scroll-fade-y's fade is at most 2.5rem, so a
              // row scrolled into view lands clear of it), and run to the
              // edge the tree scrolls in.
              className={cn(
                'relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md scroll-py-10 motion-respond supports-[animation-timeline:scroll()]:scroll-fade-y',
                'data-dropping:bg-foreground/5 data-dropping:ring-ring/50 data-dropping:ring-1',
              )}
            >
              {openFailure !== null ? (
                // Before the tree: after a failed switch the snapshot is still
                // the vault just left.
                <div className="px-2 py-1">
                  <ErrorState
                    compact
                    title={`Could not open ${openFailure.remote}`}
                    message={openFailure.message}
                    onRetry={() => void retryVaultOpen()}
                  />
                </div>
              ) : !loaded ? (
                <div aria-busy="true" aria-label="Loading files">
                  {Array.from({ length: 6 }, (_, index) => (
                    <SidebarMenuSkeleton key={index} showIcon />
                  ))}
                </div>
              ) : empty ? (
                <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
                  <p className="type-caption">No files yet. Drop some here, or start one.</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void attempt('create a document', async () => void (await newNote('')))
                    }
                  >
                    <PlusIcon aria-hidden="true" />
                    New document
                  </Button>
                </div>
              ) : (
                <Tree indent={INDENT} tree={tree} className="relative">
                  {tree.getItems().map((item) => (
                    <TreeItem
                      key={item.getId()}
                      item={item}
                      aria-current={
                        tabKey(tabForPath(item.getId())) === activeId ? 'page' : undefined
                      }
                      aria-label={`${item.getItemName()}${
                        unread.has(item.getId())
                          ? ', unread, changed since you last looked'
                          : !item.isExpanded() && unreadUnder.has(item.getId())
                            ? ', contains unread changes'
                            : ''
                      }`}
                      onContextMenu={() => setMenuTarget(item.getId())}
                      {...tabDrag(
                        item.isFolder() && !browsable.has(item.getId())
                          ? null
                          : tabForPath(item.getId()),
                        {
                          alongside: true,
                        },
                      )}
                      onAnimationEnd={() =>
                        setArrived((current) => {
                          const next = new Set(current)
                          next.delete(item.getId())
                          return next
                        })
                      }
                      arrived={arrived.has(item.getId())}
                    >
                      <TreeItemLabel
                        rowActions={subscriptionData?.remote === files.remote}
                        onClick={(event) => onLabelClick(item, event)}
                        className={cn(
                          'hover:bg-foreground/5 bg-transparent',
                          tabKey(tabForPath(item.getId())) === activeId && 'bg-foreground/10',
                        )}
                      >
                        <RowHover card={hoverOf(item.getId())} path={item.getId()}>
                          {/* A file that never syncs is muted, on the
                              contents so a selection behind stays solid;
                              muted text, not opacity, so the name stays AA. */}
                          <span
                            className={cn(
                              'flex min-w-0 flex-1 items-center gap-2',
                              ignored.has(item.getId()) && 'text-muted-foreground',
                            )}
                          >
                            <FileGlyph item={item} />
                            {item.isRenaming() ? (
                              <>
                                {renameVim.vimFieldMode && (
                                  <span
                                    className="type-caption"
                                    aria-label={`Vim ${renameVim.vimFieldMode} mode`}
                                  >
                                    {renameVim.vimFieldMode.toUpperCase()}
                                  </span>
                                )}
                                <Input
                                  {...item.getRenameInputProps()}
                                  {...renameVim.vimFieldProps}
                                  onKeyDown={(event) => {
                                    renameVim.vimFieldProps.onKeyDown?.(event)
                                    if (!event.defaultPrevented)
                                      item.getRenameInputProps().onKeyDown?.(event)
                                  }}
                                  onBlur={(event) => {
                                    renameVim.vimFieldProps.onBlur?.(event)
                                    item.getRenameInputProps().onBlur?.(event)
                                  }}
                                  autoFocus
                                  aria-label={`Rename ${item.getItemName()}`}
                                  // The name without its extension, ready to type over.
                                  onFocus={(event) => {
                                    renameVim.vimFieldProps.onFocus?.(event)
                                    item.getRenameInputProps().onFocus?.(event)
                                    const value = event.currentTarget.value
                                    const dot = value.lastIndexOf('.')
                                    event.currentTarget.setSelectionRange(
                                      0,
                                      (item.isFolder() && !browsable.has(item.getId())) || dot <= 0
                                        ? value.length
                                        : dot,
                                    )
                                  }}
                                  onClick={(event) => event.stopPropagation()}
                                  className="-my-1.5"
                                />
                              </>
                            ) : (
                              // Someone else changed it since this person
                              // looked; a closed folder says so for its files.
                              <span
                                className={cn(
                                  'truncate',
                                  (unread.has(item.getId()) ||
                                    (!item.isExpanded() && unreadUnder.has(item.getId()))) &&
                                    'text-foreground font-semibold',
                                )}
                              >
                                {displayName(item)}
                              </span>
                            )}
                            {/* An open folder leaves the warning to its files. */}
                            <HeldBackMark
                              held={item.isExpanded() ? undefined : heldUnder.get(item.getId())}
                            />
                            {subscriptionData?.remote === files.remote &&
                            !isSecretPath(item.getId())
                              ? (() => {
                                  const scope = subscriptionData.scopes.find(
                                    (entry) => entry.path === item.getId(),
                                  )
                                  if (scope === undefined) return null
                                  const inherited = scope.coveredBy !== null
                                  const label = scope.explicit
                                    ? inherited
                                      ? `Remove explicit subscription for ${item.getItemName()} (still covered by ${scope.coveredBy || 'the vault'})`
                                      : scope.baseline === null
                                        ? `Unsubscribe ${item.getItemName()} (starting revision pending)`
                                        : `Unsubscribe ${item.getItemName()}`
                                    : inherited
                                      ? `Subscribe ${item.getItemName()} explicitly (already covered by ${scope.coveredBy || 'the vault'})`
                                      : `Subscribe ${item.getItemName()}`
                                  return (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          variant="ghost"
                                          size="icon-xs"
                                          className="ms-auto"
                                          data-tree-row-action=""
                                          aria-label={label}
                                          disabled={
                                            subscriptionData.pending !== null ||
                                            subscriptionData.loading
                                          }
                                          onClick={(event) => {
                                            event.preventDefault()
                                            event.stopPropagation()
                                            void toggleSubscription(item.getId())
                                          }}
                                        >
                                          {scope.explicit ? (
                                            <BellRingIcon aria-hidden="true" className="size-3.5" />
                                          ) : inherited ? (
                                            <BellDotIcon aria-hidden="true" className="size-3.5" />
                                          ) : (
                                            <BellIcon aria-hidden="true" className="size-3.5" />
                                          )}
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent side="left">{label}</TooltipContent>
                                    </Tooltip>
                                  )
                                })()
                              : null}
                          </span>
                        </RowHover>
                      </TreeItemLabel>
                    </TreeItem>
                  ))}
                  <TreeDragLine />
                </Tree>
              )}
            </div>
          </ContextMenuTrigger>

          <ContextMenuContent className="w-52" onCloseAutoFocus={openRenameOnClose}>
            {menuTarget !== null ? <ContextMenuActions actions={rowActionsOf(menuTarget)} /> : null}
            <ContextMenuActions
              actions={[...newActionsOf(menuTarget), { kind: 'separator' }, ...viewMenu]}
            />
          </ContextMenuContent>
        </ContextMenu>
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        destructive
        title={`Delete “${deleting === null ? '' : basename(deleting)}”?`}
        description={`${
          deleting !== null && snapshot.dirs.includes(deleting)
            ? 'It and everything in it leave the vault for everyone it syncs with.'
            : 'It leaves the vault for everyone it syncs with.'
        } Its history keeps the last version.`}
        confirmLabel="Delete"
        onConfirm={() => {
          if (deleting !== null) remove(deleting)
        }}
      />
      <AskNameDialog
        asking={asking}
        onClose={() => setAsking(null)}
        onMake={(name) =>
          asking === null
            ? Promise.resolve()
            : made(asking.create, asking.parent, name).then(() => undefined)
        }
      />
    </SidebarGroup>
  )
}
