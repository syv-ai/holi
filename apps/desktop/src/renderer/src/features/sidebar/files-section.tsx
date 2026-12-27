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
import { toast } from '@/lib/toast'
import {
  appParentRefusal,
  holiWebLink,
  isLocalOnlyPath,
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
import { basename, isWindowsPath, joinPath, parentOf, sourceInside } from '@/lib/tree-paths'
import { canMoveInto, nameStemEnd } from '@/lib/tree-view'
import { trpc } from '@/lib/trpc'
import { setSubscriptionAtom } from '@/state/subscriptions'
import { useTabDrag } from '@/features/shell/use-tab-drag'
import { openingBeside } from '@/state/alt-open'
import {
  canStartConversationAtom,
  newAgentSessionAtom,
  startSessionWithFilesAtom,
} from '@/state/agents-slots'
import { openDialogAtom } from '@/state/dialogs'
import { startVaultAppAtom, vaultAppOfferAtom } from '@/state/document-runs'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { closeTabsWhere } from '@/state/shell-workspace'
import { parseTabKey, tabKey, tabPath, CATCH_UP_KEY } from '@/state/tab-descriptor'
import { shellTabForPathAtom } from '@/state/surfaces'
import { claimsAtom, folderClaimsAtom, runningPluginsAtom } from '@/state/plugins'
import { setTreeOrderAtom, treeOrderAtom } from '@/state/tree-order'
import { markReadAtom, unreadAtom, unreadErrorAtom, invalidateUnread } from '@/state/unread'
import {
  createFolderAtom,
  activeRemoteAtom,
  openedRemoteAtom,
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
import { useNewApp } from '@/features/apps/use-new-app'
import {
  newActions,
  pluginRowActions,
  rowActions,
  viewActions,
  type FileCreate,
} from './file-menu-actions'
import { displayName, FileGlyph, HeldBackMark, RowHover } from './file-row'
import { attempt, freeName, useCreateDocument, useFiles } from './use-files'

const INDENT = 16

export function FilesSection({
  activeId,
  onOpen,
  onMoved,
  onOpenSearch,
}: {
  activeId: string | null
  onOpen: (path: string) => void
  onOpenSearch: () => void
  onMoved: (moves: Move[]) => void
}) {
  const files = useFiles()
  const navigation = useAtomValue(vaultNavigationKeyAtom)
  const renameVim = useVimField('file-rename')
  const store = useStore()
  const mounted = useRef(true)
  const loaded = useAtomValue(snapshotLoadedAtom)
  const activeRemote = useAtomValue(activeRemoteAtom)
  const openedRemote = useAtomValue(openedRemoteAtom)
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
  const notes = useMemo(() => {
    const paths = new Set(snapshot.docs.map((doc) => doc.path))
    for (const { path } of snapshot.files) {
      if (path.endsWith('.md') && isLocalOnlyPath(path) && !isSecretPath(path)) paths.add(path)
    }
    return paths
  }, [snapshot.docs, snapshot.files])
  const ignored = useAtomValue(ignoredPathsAtom)
  const heldBack = useAtomValue(heldBackAtom)
  const resolveHeldBack = useSetAtom(resolveHeldBackAtom)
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
  const unreadUnder = useMemo(
    () => unreadFolders(files.paths.filter((path) => unread.has(path))),
    [files.paths, unread],
  )
  const openDialog = useSetAtom(openDialogAtom)
  const vaultAppOffer = useAtomValue(vaultAppOfferAtom)
  const startVaultApp = useSetAtom(startVaultAppAtom)
  const canStartSession = useAtomValue(canStartConversationAtom)
  const newAgentSession = useSetAtom(newAgentSessionAtom)
  const hasAgents = useAtomValue(runningPluginsAtom).some(
    (plugin) => plugin.agentsMode?.newSession !== undefined,
  )
  const startSession = useSetAtom(startSessionWithFilesAtom)
  const openTab = useSetAtom(openTabAtom)
  const tabForPath = useAtomValue(shellTabForPathAtom)
  const creates = claims.flatMap((claim) =>
    claim.create === undefined ? [] : [{ ...claim.create, entry: claim.folder?.entry }],
  )
  const urlCreate = creates.find((create) => create.fromUrl === true)
  const hoverOf = (path: string) =>
    claims.find((claim) => claim.hover !== undefined && claim.match(path))?.hover
  const [asking, setAsking] = useState<{
    create: FileCreate
    parent: string
  } | null>(null)
  const vaults = useAtomValue(vaultsAtom)
  const createDocument = useCreateDocument()
  const createFolder = useSetAtom(createFolderAtom)
  const moveNotes = useSetAtom(moveNotesAtom)
  const keepInVault = useSetAtom(keepInVaultAtom)
  const deleteMany = useSetAtom(deleteManyAtom)
  const setWorkspace = useSetAtom(shellWorkspaceAtom)
  const importFiles = useSetAtom(importFilesAtom)
  const loadSnapshot = useSetAtom(loadSnapshotAtom)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [deleteTitlePath, setDeleteTitlePath] = useState<string | null>(null)
  const askDelete = (path: string) => {
    setDeleteTitlePath(path)
    setDeleting(path)
  }
  const [dropping, setDropping] = useState(false)
  const [menuTarget, setMenuTarget] = useState<string | null>(null)
  const renameNext = useRef<string | null>(null)
  const namingNext = useRef(false)
  const launchingSession = useRef(false)
  const askingNext = useRef<{ create: FileCreate; parent: string } | null>(null)
  const newApp = useNewApp()
  const newAppNext = useRef<string | null>(null)
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set())
  const [landing, setLanding] = useState<{
    paths: string[]
    directory?: boolean
    navigation: string
    name: boolean
    remote: string | null
  } | null>(null)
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
    if (openFailed) {
      subscriptionRequest.current += 1
      setSubscriptionData(null)
      return
    }
    if (!loaded || activeRemote !== files.remote || openedRemote !== files.remote) return
    void loadSubscriptions(files.remote)
  }, [files.remote, loaded, activeRemote, openedRemote, openFailed, loadSubscriptions])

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

  async function move(moves: Move[], folders: Move[] = []): Promise<boolean> {
    const remote = files.remote
    if ((await moveNotes({ moves, folders })) === 'declined') return false
    if (stillCurrent(remote)) onMoved(moves)
    return true
  }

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
    if (!(await move(moves, folders))) return []
    return sources.map((source) => joinPath(dest, basename(source)))
  }

  async function dropPaths(sources: string[], dest: string) {
    const root = vaults.find((vault) => vault.remote === files.remote)?.path
    const inside: string[] = []
    const outside: string[] = []
    const index = vaultPathIndex(files.taken, sources.some(isWindowsPath) ? 'win32' : 'posix')
    for (const source of sources) {
      const rel = root ? sourceInside(root, source, index) : null
      if (rel === null) outside.push(source)
      else inside.push(rel)
    }
    const moved = inside.length > 0 ? await moveInto(inside, dest) : []
    const { imported, skipped, refused } =
      outside.length > 0
        ? await importFiles(outside, dest)
        : { imported: [], skipped: [], refused: undefined }
    if (refused !== undefined) toast.error('Couldn’t add the files.', { description: refused })
    const notAdded = skipped.map(({ name, reason }) => `${name}: ${reason}`)
    if (notAdded.length === 1) toast.error(notAdded[0]!)
    else if (notAdded.length > 1)
      toast.error(`Couldn’t add ${notAdded.length} files.`, { description: notAdded.join('\n') })
    land([...moved, ...imported])
  }

  async function rename(item: ItemInstance<TreeItemData>, value: string) {
    const from = item.getId()
    const name = value.trim()
    if (name === '' || name === item.getItemName()) return
    if (name.includes('/')) {
      toast.error('Use a name without “/”.')
      return
    }
    const isFolder = item.getItemData()?.isFolder === true
    const noteName = notes.has(from) ? name.replace(/\.md$/i, '') + '.md' : name
    const to = joinPath(parentOf(from), noteName)
    if (to === from) return
    if (files.taken.has(to)) {
      toast.error(`“${name}” already exists in this folder. Choose another name.`)
      return
    }
    const remote = files.remote
    if (remote === null) return
    const parent = parentOf(from)
    const siblings = order[parent]
    const inside = order[from]
    const moves = isFolder ? planRenameFolder(files.allPaths, from, name).moves : [{ from, to }]
    const moved = await move(moves, isFolder ? [{ from, to }] : [])
    if (moved && stillCurrent(remote)) {
      if (siblings?.includes(from))
        setOrder(
          parent,
          siblings.map((id) => (id === from ? to : id)),
        )
      if (inside)
        setOrder(
          to,
          inside.map((id) => joinPath(to, id.slice(from.length + 1))),
        )
      land([to])
    }
  }

  async function onDrop(items: ItemInstance<TreeItemData>[], target: DragTarget<TreeItemData>) {
    const dest = folderOf(target.item)
    const sources = items.map((item) => item.getId())
    const moving = sources.filter((source) => parentOf(source) !== dest)
    const moved = moving.length > 0 ? await moveInto(moving, dest) : []
    if (moving.length > 0 && moved.length === 0) return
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

  const tabDrag = useTabDrag()
  const handledFolderDocumentClick = useRef<string | null>(null)
  const tree = useTree<TreeItemData>({
    rootItemId: ROOT_ID,
    indent: INDENT,
    hotkeys: {
      completeRenaming: { ...renamingFeature.hotkeys!.completeRenaming!, preventDefault: true },
    },
    getItemName: (item) => {
      const name = item.getItemData()?.name ?? ''
      return notes.has(item.getId()) ? name.slice(0, -3) : name
    },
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
      void attempt(`rename “${basename(item.getId())}”`, () => rename(item, value)),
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

  useEffect(() => {
    tree.rebuildTree()
  }, [data, tree])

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

  useRequest(
    revealInFilesRequestAtom,
    ({ path, directory, remote, navigation: requestedNavigation }) => {
      if (requestedNavigation !== undefined && requestedNavigation !== navigation) return
      if (remote != null && remote !== files.remote) return false
      if (directory) files.revealHidden(path)
      if (data[path] === undefined || (directory && !snapshot.dirs.includes(path))) return false
      land([path], { directory: directory === true })
    },
    { catchUp: true },
  )

  function onLabelClick(item: ItemInstance<TreeItemData>, event: MouseEvent<HTMLElement>) {
    const path = item.getId()
    const openable = !item.isFolder() || browsable.has(path)
    const beside = !event.shiftKey && (event.metaKey || event.ctrlKey || event.altKey)
    if (openable && beside) {
      if (event.altKey) event.ctrlKey = true
      if (item.isFolder()) handledFolderDocumentClick.current = path
      if (event.altKey) openingBeside()
      event.preventDefault()
      tree.setSelectedItems([])
      item.setFocused()
      tree.updateDomFocus()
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

  const { open: sidebarOpen } = useSidebar()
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
    await loadSnapshot()
    if (!stillCurrent(remote)) return false
    const suffix = create.entry === undefined ? null : `/${create.entry}`
    const opened = suffix !== null && path.endsWith(suffix) ? path.slice(0, -suffix.length) : path
    land([opened], { name: untitled })
    onOpen(opened)
    return true
  }

  function droppedUrl(data: DataTransfer): string | null {
    if (urlCreate === undefined || data.files.length > 0) return null
    const listed = data
      .getData('text/uri-list')
      .split(/\r?\n/)
      .find((line) => line !== '' && !line.startsWith('#'))
    const url = (listed ?? data.getData('text/plain')).trim()
    return /^https?:\/\//i.test(url) ? url : null
  }

  function dropUrl(url: string, parent: string) {
    if (urlCreate === undefined) return
    void attempt('save the link', async () => {
      await made(urlCreate, parent, url)
    })
  }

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

  async function newNote(parent: string, { name = false } = {}): Promise<boolean> {
    const remote = files.remote
    if (remote === null) return false
    const path = await createDocument(parent)
    if (path === null || !stillCurrent(remote)) return false
    land([path], { name })
    onOpen(path)
    return true
  }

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

  function copyPath(path: string, form: 'relative' | 'absolute') {
    const remote = files.remote
    if (form === 'relative') void copyText(path, 'Path copied', path)
    else if (remote !== null)
      void copyText(trpc.files.absolutePath.query({ remote, path }), 'Path copied', path)
  }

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

  function sessionFiles(id: string) {
    const item = tree.getItemInstance(id)
    const rows = item.isSelected() ? tree.getSelectedItems() : [item]
    return rows.map((row) => ({ path: row.getId(), folder: snapshot.dirs.includes(row.getId()) }))
  }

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
        remove: askDelete,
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
        share: (path) => {
          const remote = files.remote
          if (remote !== null)
            void attempt(`share “${basename(path)}”`, () => keepInVault(path, remote))
        },
        ...(Array.from(unread).some((path) => path === id || path.startsWith(`${id}/`))
          ? { markRead: (path: string) => void markRead(path) }
          : {}),
      },
    })
  }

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
          const folderDoc =
            tab?.kind === 'surface' && folderClaims.some((c) => c.folder.surface === tab.surface)
          const path = tabPath(key) ?? (folderDoc ? (tab.id ?? null) : null)
          return path !== null && inside(path)
        }),
      )
    })
  }

  function newParent(target: string | null): string {
    if (target === null || target === ROOT_ID) return ''
    const item = tree.getItemInstance(target)
    return item.isFolder() && !browsable.has(target) ? target : parentOf(target)
  }

  const newActionsOf = (target: string | null, from: 'row' | 'header'): MenuAction[] => {
    const parent = newParent(target)
    const appParent =
      appParentRefusal(parent) === null ? parent : from === 'header' ? '' : undefined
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
        newApp:
          newApp === undefined || appParent === undefined
            ? undefined
            : () => {
                newAppNext.current = appParent
              },
      },
    })
  }

  const viewMenu = viewActions({
    showTasks: files.showTasks,
    showHidden: files.showHidden,
    on: {
      toggleTasks: files.toggleTasks,
      toggleHidden: files.toggleHidden,
      collapseAll: () => tree.collapseAll(),
    },
  })

  function openRenameOnClose(event: Event) {
    if (launchingSession.current) {
      launchingSession.current = false
      event.preventDefault()
      return
    }
    const ask = askingNext.current
    if (ask !== null) {
      askingNext.current = null
      event.preventDefault()
      setAsking(ask)
      return
    }
    const appParent = newAppNext.current
    if (appParent !== null) {
      newAppNext.current = null
      event.preventDefault()
      newApp?.(appParent)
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
              <DropdownMenuActions
                actions={[
                  ...newActionsOf(focused?.getId() ?? null, 'header'),
                  ...(hasAgents
                    ? ([
                        {
                          kind: 'item',
                          label: 'New agent session',
                          run: () => {
                            launchingSession.current = newAgentSession()
                          },
                        },
                      ] satisfies MenuAction[])
                    : []),
                ]}
              />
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
                  ...newActionsOf(focused?.getId() ?? null, 'header'),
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
      {unreadError !== null && activeRemote !== null && openedRemote === activeRemote ? (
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
              className={cn(
                'relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md scroll-py-10 motion-respond supports-[animation-timeline:scroll()]:scroll-fade-y',
                'data-dropping:bg-foreground/5 data-dropping:ring-ring/50 data-dropping:ring-1',
              )}
            >
              {openFailure !== null ? (
                <div className="px-2 py-1">
                  <ErrorState
                    compact
                    title={`Could not open ${openFailure.remote}`}
                    message={openFailure.message}
                    onRetry={() => void retryVaultOpen()}
                  />
                </div>
              ) : !loaded || (activeRemote !== null && openedRemote !== activeRemote) ? (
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
                      aria-label={`${basename(item.getId())}${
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
                                  aria-label={`Rename ${basename(item.getId())}`}
                                  onFocus={(event) => {
                                    renameVim.vimFieldProps.onFocus?.(event)
                                    item.getRenameInputProps().onFocus?.(event)
                                    const value = event.currentTarget.value
                                    event.currentTarget.setSelectionRange(
                                      0,
                                      item.isFolder() && !browsable.has(item.getId())
                                        ? value.length
                                        : notes.has(item.getId())
                                          ? nameStemEnd(basename(item.getId()))
                                          : nameStemEnd(value),
                                    )
                                  }}
                                  onClick={(event) => event.stopPropagation()}
                                  className="-my-1.5"
                                />
                              </>
                            ) : (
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
                                      ? `Remove explicit subscription for ${basename(item.getId())} (still covered by ${scope.coveredBy || 'the vault'})`
                                      : scope.baseline === null
                                        ? `Unsubscribe ${basename(item.getId())} (starting revision pending)`
                                        : `Unsubscribe ${basename(item.getId())}`
                                    : inherited
                                      ? `Subscribe ${basename(item.getId())} explicitly (already covered by ${scope.coveredBy || 'the vault'})`
                                      : `Subscribe ${basename(item.getId())}`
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
              actions={[...newActionsOf(menuTarget, 'row'), { kind: 'separator' }, ...viewMenu]}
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
        title={`Delete “${deleteTitlePath === null ? '' : basename(deleteTitlePath)}”?`}
        description={`${
          deleteTitlePath !== null && snapshot.dirs.includes(deleteTitlePath)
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
