// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)
import type {
  CascaderCollapse,
  CascaderFlatNode,
  CascaderIndex,
  CascaderNode,
  CascaderPathSegment,
  CascaderSelectable,
} from "@/components/ui/cascader/cascader-types"

export const CASCADER_ROOT_KEY = "\u0000root"

export const CASCADER_MORE_PREFIX = "\u0000more:"



export const CASCADER_LIST_HEIGHT_CLASS =
  "max-h-[min(var(--available-height,100vh),var(--cascader-max-height,24rem))]"

export const CASCADER_LIST_PAD_CLASS =
  "[--cascader-list-pad:4px]"

export const CASCADER_SCROLL_CLASS =
  "size-full min-h-0 **:data-[slot=scroll-area-viewport]:h-full **:data-[slot=scroll-area-viewport]:overscroll-contain **:data-[slot=scroll-area-viewport]:scroll-py-[max(var(--cascader-list-pad,4px),4px)]"

export const CASCADER_ROWS_CLASS = "p-(--cascader-list-pad,4px) data-empty:p-0"


const CASCADER_TAB_STOP_SELECTOR =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

const CASCADER_TAB_SKIP_SELECTOR = '[data-slot="scroll-area-viewport"]'

const CASCADER_TAB_HIDDEN_SELECTOR = "[hidden],[inert],[aria-hidden='true']"

function getCascaderTabStops(panel: HTMLElement): HTMLElement[] {
  const stops = Array.from(
    panel.querySelectorAll<HTMLElement>(CASCADER_TAB_STOP_SELECTOR)
  )
  return stops.filter(
    (stop) =>
      stop.getAttribute("tabindex") !== "-1" &&
      !stop.matches(CASCADER_TAB_SKIP_SELECTOR) &&
      !stop.closest(CASCADER_TAB_HIDDEN_SELECTOR)
  )
}

export function getCascaderFooterStops(scope: HTMLElement): HTMLElement[] {
  const footer = scope.matches('[data-slot="cascader-footer"]')
    ? scope
    : scope.querySelector<HTMLElement>('[data-slot="cascader-footer"]')
  if (!footer) return []
  return getCascaderTabStops(footer)
}

export function focusCascaderHome(from: HTMLElement): void {
  const panel = from.closest<HTMLElement>('[data-slot="cascader-panel"]')
  const home =
    panel?.querySelector<HTMLElement>('[data-slot="cascader-input"]') ??
    from.closest<HTMLElement>('[data-slot="cascader-content"]') ??
    panel
  if (home && home === panel && !home.hasAttribute("tabindex")) {
    home.setAttribute("tabindex", "-1")
  }
  home?.focus()
}

export function getCascaderTabTarget(
  panel: HTMLElement,
  from: Element | null,
  backwards: boolean
): HTMLElement | null {
  const stops = getCascaderTabStops(panel)
  if (stops.length === 0 || !from) return null

  const index = stops.indexOf(from as HTMLElement)
  if (index !== -1) return stops[index + (backwards ? -1 : 1)] ?? null

  if (backwards) {
    for (let i = stops.length - 1; i >= 0; i -= 1) {
      const position = from.compareDocumentPosition(stops[i]!)
      if (position & Node.DOCUMENT_POSITION_PRECEDING) return stops[i]!
    }
    return null
  }

  for (const stop of stops) {
    const position = from.compareDocumentPosition(stop)
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return stop
  }
  return null
}

export function isCascaderRtl(element: Element, provided: string): boolean {
  if (provided === "rtl") return true
  const explicit = element.closest("[dir]")?.getAttribute("dir")?.toLowerCase()
  if (explicit === "rtl") return true
  if (explicit === "ltr") return false
  return (
    element.ownerDocument?.defaultView?.getComputedStyle(element).direction ===
    "rtl"
  )
}

export function createCascaderMoreNode<T = unknown>(
  parentKey: string,
  loadedCount = 0
): CascaderNode<T> {
  return {
    value: `${CASCADER_MORE_PREFIX}${parentKey}`,
    label: "",
    count: loadedCount,
  }
}

export function isCascaderMoreNode<T>(node: CascaderNode<T>): boolean {
  return node.value.startsWith(CASCADER_MORE_PREFIX)
}

export function getCascaderMoreParent<T>(node: CascaderNode<T>): string | null {
  if (!isCascaderMoreNode(node)) return null
  return node.value.slice(CASCADER_MORE_PREFIX.length)
}

export function buildCascaderIndex<T = unknown>(
  items: readonly CascaderNode<T>[] | undefined,
  getParent?: (node: CascaderNode<T>) => string | null | undefined
): CascaderIndex<T> {
  const byValue = new Map<string, CascaderNode<T>>()
  const childrenOf = new Map<string, CascaderNode<T>[]>()
  const parentOf = new Map<string, string | null>()
  const depthOf = new Map<string, number>()
  const all: CascaderNode<T>[] = []

  const push = (parentKey: string, node: CascaderNode<T>) => {
    const bucket = childrenOf.get(parentKey)
    if (bucket) {
      bucket.push(node)
    } else {
      childrenOf.set(parentKey, [node])
    }
  }

  if (getParent) {
    for (const node of items ?? []) {
      if (node == null) {
        if (process.env.NODE_ENV !== "production") {
          warnCascaderOnce(
            "nullish-entry",
            "Ignored a null or undefined entry in `items` or `children`. Check the arrays you pass in."
          )
        }
        continue
      }
      if (byValue.has(node.value)) continue
      byValue.set(node.value, node)
      all.push(node)
    }

    for (const node of all) {
      const rawParent = getParent(node)
      const parent =
        rawParent != null && byValue.has(rawParent) ? rawParent : null
      parentOf.set(node.value, parent)
      push(parent ?? CASCADER_ROOT_KEY, node)
    }

    for (const node of all) {
      let depth = 0
      let cursor = parentOf.get(node.value) ?? null
      const seen = new Set<string>([node.value])
      while (cursor != null && !seen.has(cursor)) {
        seen.add(cursor)
        depth += 1
        cursor = parentOf.get(cursor) ?? null
      }
      depthOf.set(node.value, depth)
    }
  } else {
    const walk = (
      nodes: readonly CascaderNode<T>[] | undefined,
      parent: string | null,
      depth: number
    ) => {
      for (const node of nodes ?? []) {
        if (node == null) {
          if (process.env.NODE_ENV !== "production") {
            warnCascaderOnce(
              "nullish-entry",
              "Ignored a null or undefined entry in `items` or `children`. Check the arrays you pass in."
            )
          }
          continue
        }
        if (byValue.has(node.value)) continue
        byValue.set(node.value, node)
        parentOf.set(node.value, parent)
        depthOf.set(node.value, depth)
        all.push(node)
        push(parent ?? CASCADER_ROOT_KEY, node)
        if (node.children?.length) walk(node.children, node.value, depth + 1)
      }
    }
    walk(items, null, 0)
  }

  return {
    byValue,
    childrenOf,
    parentOf,
    depthOf,
    roots: childrenOf.get(CASCADER_ROOT_KEY) ?? [],
    all,
  }
}

const BRANCH_COPIES = new WeakMap<object, object>()

function asCascaderBranch<T>(node: CascaderNode<T>): CascaderNode<T> {
  if (node.hasChildren) return node
  let copy = BRANCH_COPIES.get(node) as CascaderNode<T> | undefined
  if (!copy) {
    copy = { ...node, hasChildren: true }
    BRANCH_COPIES.set(node, copy)
  }
  return copy
}

export function mergeCascaderIndex<T = unknown>(
  base: CascaderIndex<T>,
  pages: ReadonlyMap<string, readonly CascaderNode<T>[]>,
  detached?: ReadonlyMap<string, CascaderNode<T>>,
  links?: ReadonlyMap<string, string>,
  paging?: ReadonlySet<string>
): CascaderIndex<T> {
  if (pages.size === 0 && !detached?.size) return base

  const byValue = new Map(base.byValue)
  const childrenOf = new Map(base.childrenOf)
  const parentOf = new Map(base.parentOf)
  const depthOf = new Map(base.depthOf)

  const copied = new Set<string>()
  const append = (parentKey: string, node: CascaderNode<T>) => {
    let bucket = childrenOf.get(parentKey)
    if (!copied.has(parentKey)) {
      bucket = bucket ? bucket.slice() : []
      childrenOf.set(parentKey, bucket)
      copied.add(parentKey)
    }
    bucket!.push(node)
  }

  const insert = (parentKey: string, nodes: readonly CascaderNode<T>[]) => {
    for (const node of nodes) {
      if (byValue.has(node.value)) continue
      byValue.set(node.value, node)
      parentOf.set(
        node.value,
        parentKey === CASCADER_ROOT_KEY ? null : parentKey
      )
      append(parentKey, node)
      if (node.children?.length) insert(node.value, node.children)
    }
  }

  for (const [parentKey, nodes] of pages) insert(parentKey, nodes)

  const pinned = new Set<string>()
  const hidden = new Set<string>()
  const linkParents = new Set(links?.values())
  for (const [value, parentKey] of links ?? []) {
    const linked = detached?.get(value)
    if (!linked || byValue.has(value)) continue
    const node = linkParents.has(value) ? asCascaderBranch(linked) : linked
    byValue.set(value, node)
    parentOf.set(value, parentKey === CASCADER_ROOT_KEY ? null : parentKey)
    if (paging?.has(parentKey)) {
      append(parentKey, node)
      pinned.add(value)
    } else if (pages.has(parentKey) || base.childrenOf.has(parentKey)) {
      hidden.add(value)
    }
  }

  for (const value of byValue.keys()) {
    if (depthOf.has(value)) continue
    let depth = 0
    let cursor = parentOf.get(value) ?? null
    const seen = new Set<string>([value])
    while (cursor != null && !seen.has(cursor)) {
      seen.add(cursor)
      depth += 1
      cursor = parentOf.get(cursor) ?? null
    }
    depthOf.set(value, depth)
  }

  const roots = childrenOf.get(CASCADER_ROOT_KEY) ?? []

  const all: CascaderNode<T>[] = []
  const visited = new Set<string>()
  const walk = (nodes: readonly CascaderNode<T>[]) => {
    for (const node of nodes) {
      if (visited.has(node.value)) continue
      visited.add(node.value)
      all.push(node)
      const children = childrenOf.get(node.value)
      if (children?.length) walk(children)
    }
  }
  walk(roots)

  for (const [value, node] of byValue) {
    if (visited.has(value) || hidden.has(value)) continue
    visited.add(value)
    all.push(node)
  }

  if (detached) {
    for (const [value, node] of detached) {
      if (byValue.has(value)) continue
      byValue.set(value, node)
    }
  }

  return { byValue, childrenOf, parentOf, depthOf, roots, all, pinned, hidden }
}

const LISTED_VALUES = new WeakMap<object, ReadonlySet<string>>()

export function getCascaderListedValues<T>(
  index: CascaderIndex<T>
): ReadonlySet<string> {
  let listed = LISTED_VALUES.get(index)
  if (listed) return listed
  const seen = new Set<string>()
  const walk = (nodes: readonly CascaderNode<T>[]) => {
    for (const node of nodes) {
      if (seen.has(node.value)) continue
      seen.add(node.value)
      const children = index.childrenOf.get(node.value)
      if (children?.length) walk(children)
    }
  }
  walk(index.roots)
  listed = seen
  LISTED_VALUES.set(index, listed)
  return listed
}

export function withCascaderMoreRow<T>(
  rows: readonly CascaderNode<T>[],
  more: CascaderNode<T>,
  pinned?: ReadonlySet<string>
): CascaderNode<T>[] {
  const at = pinned?.size ? rows.findIndex((row) => pinned.has(row.value)) : -1
  if (at === -1) return [...rows, more]
  return [...rows.slice(0, at), more, ...rows.slice(at)]
}

export function getCascaderChildren<T>(
  index: CascaderIndex<T>,
  parent?: string | null
): CascaderNode<T>[] {
  return index.childrenOf.get(parent ?? CASCADER_ROOT_KEY) ?? []
}

export function isCascaderBranch<T>(
  index: CascaderIndex<T>,
  node: CascaderNode<T>
): boolean {
  if (node.hasChildren) return true
  return (index.childrenOf.get(node.value)?.length ?? 0) > 0
}

export function getCascaderCount<T>(
  index: CascaderIndex<T>,
  node: CascaderNode<T>
): number {
  if (typeof node.count === "number") return node.count
  return index.childrenOf.get(node.value)?.length ?? 0
}

export function isCascaderDisabled<T>(
  index: CascaderIndex<T>,
  node: CascaderNode<T>
): boolean {
  if (node.disabled || index.byValue.get(node.value)?.disabled) return true
  const seen = new Set<string>([node.value])
  let cursor = index.parentOf.get(node.value) ?? null
  while (cursor != null && !seen.has(cursor)) {
    seen.add(cursor)
    if (index.byValue.get(cursor)?.disabled) return true
    cursor = index.parentOf.get(cursor) ?? null
  }
  return false
}

export function isCascaderSelectable<T>(
  index: CascaderIndex<T>,
  node: CascaderNode<T>,
  selectable: CascaderSelectable<T>
): boolean {
  if (isCascaderMoreNode(node)) return false
  if (isCascaderDisabled(index, node)) return false
  if (typeof selectable === "function") return selectable(node)
  if (selectable === "any") return true
  return !isCascaderBranch(index, node)
}

export function getCascaderPath<T>(
  index: CascaderIndex<T>,
  value: string | null | undefined
): CascaderNode<T>[] {
  if (value == null) return []
  const chain: CascaderNode<T>[] = []
  const seen = new Set<string>()
  let cursor: string | null | undefined = value
  while (cursor != null && !seen.has(cursor)) {
    seen.add(cursor)
    const node = index.byValue.get(cursor)
    if (!node) break
    chain.push(node)
    cursor = index.parentOf.get(cursor) ?? null
  }
  return chain.reverse()
}

export function foldCascaderText(text: string): string {
  return text.toLocaleLowerCase()
}

export function normalizeCascaderQuery(query: string): string {
  return foldCascaderText(query.trim())
}

export function matchesCascaderQuery<T>(
  node: CascaderNode<T>,
  normalized: string
): boolean {
  if (!normalized) return true
  if (foldCascaderText(node.label ?? "").includes(normalized)) return true
  if (node.keywords) {
    for (const keyword of node.keywords) {
      if (foldCascaderText(keyword).includes(normalized)) return true
    }
  }
  return false
}

export function filterCascaderLevel<T>(
  nodes: readonly CascaderNode<T>[],
  query: string,
  matches: (
    node: CascaderNode<T>,
    normalized: string
  ) => boolean = matchesCascaderQuery
): CascaderNode<T>[] {
  const normalized = normalizeCascaderQuery(query)
  if (!normalized) return nodes as CascaderNode<T>[]
  return nodes.filter((node) => matches(node, normalized))
}

export function searchCascaderDeep<T>(
  index: CascaderIndex<T>,
  query: string,
  options: {
    within?: string | null
    limit?: number
    matches?: (node: CascaderNode<T>, normalized: string) => boolean
  } = {}
): CascaderNode<T>[] {
  const normalized = normalizeCascaderQuery(query)
  if (!normalized) return []

  const { within, limit = 200, matches = matchesCascaderQuery } = options
  const results: CascaderNode<T>[] = []

  const ancestry = within == null ? null : new Map<string, boolean>()
  const isWithin = (node: CascaderNode<T>) => {
    if (within == null || !ancestry) return true
    const trail: string[] = []
    let answer = false
    let cursor: string | null | undefined = index.parentOf.get(node.value)
    while (cursor != null) {
      if (cursor === within) {
        answer = true
        break
      }
      const cached = ancestry.get(cursor)
      if (cached !== undefined) {
        answer = cached
        break
      }
      ancestry.set(cursor, false)
      trail.push(cursor)
      cursor = index.parentOf.get(cursor) ?? null
    }
    if (answer) for (const value of trail) ancestry.set(value, true)
    return answer
  }

  for (const node of index.all) {
    if (results.length >= limit) break
    if (!matches(node, normalized)) continue
    if (!isWithin(node)) continue
    results.push(node)
  }

  return results
}

export function flattenCascaderTree<T>(
  index: CascaderIndex<T>,
  expanded: ReadonlySet<string>,
  sentinels?: ReadonlySet<string>
): CascaderFlatNode<T>[] {
  const rows: CascaderFlatNode<T>[] = []

  const walk = (
    nodes: readonly CascaderNode<T>[],
    parentKey: string,
    depth: number
  ) => {
    const items = sentinels?.has(parentKey)
      ? withCascaderMoreRow(
          nodes,
          createCascaderMoreNode<T>(parentKey, nodes.length),
          index.pinned
        )
      : nodes
    const setSize = items.length
    for (let i = 0; i < items.length; i += 1) {
      const node = items[i]!
      if (isCascaderMoreNode(node)) {
        rows.push({
          node,
          depth,
          branch: false,
          expanded: false,
          setSize,
          posInSet: i + 1,
        })
        continue
      }
      const branch = isCascaderBranch(index, node)
      const isExpanded = branch && expanded.has(node.value)
      rows.push({
        node,
        depth,
        branch,
        expanded: isExpanded,
        setSize,
        posInSet: i + 1,
      })
      if (isExpanded) {
        walk(index.childrenOf.get(node.value) ?? [], node.value, depth + 1)
      }
    }
  }

  walk(index.roots, CASCADER_ROOT_KEY, 0)
  return rows
}

export function collapseCascaderPath<T>(
  path: readonly CascaderNode<T>[],
  options: { maxSegments?: number; collapse?: CascaderCollapse } = {}
): CascaderPathSegment<T>[] {
  const { maxSegments = 3, collapse = "middle" } = options

  const asNodes = (
    nodes: readonly CascaderNode<T>[]
  ): CascaderPathSegment<T>[] =>
    nodes.map((node) => ({ type: "node" as const, node }))

  if (collapse === "none" || maxSegments <= 0 || path.length <= maxSegments) {
    return asNodes(path)
  }

  if (collapse === "start") {
    const tail = path.slice(path.length - maxSegments)
    return [
      { type: "ellipsis", hidden: path.slice(0, path.length - maxSegments) },
      ...asNodes(tail),
    ]
  }

  const head = path.slice(0, 1)
  const tailCount = maxSegments - 1
  const tail = path.slice(path.length - tailCount)
  const hidden = path.slice(1, path.length - tailCount)

  if (hidden.length === 0) return asNodes(path)

  return [...asNodes(head), { type: "ellipsis", hidden }, ...asNodes(tail)]
}


const SELECTION_CHILDREN = new WeakMap<object, Map<string, unknown[]>>()

function getSelectionChildren<T>(
  index: CascaderIndex<T>
): Map<string, CascaderNode<T>[]> {
  let map = SELECTION_CHILDREN.get(index) as
    | Map<string, CascaderNode<T>[]>
    | undefined
  if (map) return map
  map = new Map()
  for (const [value, parent] of index.parentOf) {
    const node = index.byValue.get(value)
    if (!node || index.hidden?.has(value)) continue
    const key = parent ?? CASCADER_ROOT_KEY
    const bucket = map.get(key)
    if (bucket) bucket.push(node)
    else map.set(key, [node])
  }
  SELECTION_CHILDREN.set(index, map)
  return map
}

export function collectCascaderSubtree<T>(
  index: CascaderIndex<T>,
  value: string
): CascaderNode<T>[] {
  const root = index.byValue.get(value)
  if (!root) return []

  const childrenOf = getSelectionChildren(index)
  const out: CascaderNode<T>[] = []
  const seen = new Set<string>()
  const walk = (node: CascaderNode<T>) => {
    if (seen.has(node.value)) return
    seen.add(node.value)
    out.push(node)
    const children = childrenOf.get(node.value)
    if (children) for (const child of children) walk(child)
  }
  walk(root)
  return out
}

export function applyCascadeSelection<T>(
  index: CascaderIndex<T>,
  selected: readonly string[],
  value: string,
  select: boolean,
  isSelectable: (node: CascaderNode<T>) => boolean = () => true
): string[] {
  const next = new Set(selected)
  const subtree = collectCascaderSubtree(index, value)

  if (subtree.length === 0) {
    if (select) next.add(value)
    else next.delete(value)
  }

  for (const node of subtree) {
    if (node.value !== value && !isSelectable(node)) continue
    if (select) next.add(node.value)
    else next.delete(node.value)
  }

  const seen = new Set<string>([value])
  let cursor = index.parentOf.get(value) ?? null
  while (cursor != null && !seen.has(cursor)) {
    seen.add(cursor)
    const parent = index.byValue.get(cursor)
    const children = getSelectionChildren(index).get(cursor) ?? []
    const selectable = children.filter((child) => isSelectable(child))
    const full =
      selectable.length > 0 &&
      selectable.every((child) => next.has(child.value)) &&
      !!parent &&
      isSelectable(parent)
    if (full) next.add(cursor)
    else next.delete(cursor)
    cursor = index.parentOf.get(cursor) ?? null
  }

  return Array.from(next)
}

export function getCascaderSelectedDescendants<T>(
  index: CascaderIndex<T>,
  selected: readonly string[]
): Map<string, number> {
  const counts = new Map<string, number>()

  for (const value of selected) {
    const seen = new Set<string>([value])
    let cursor = index.parentOf.get(value) ?? null
    while (cursor != null && !seen.has(cursor)) {
      seen.add(cursor)
      counts.set(cursor, (counts.get(cursor) ?? 0) + 1)
      cursor = index.parentOf.get(cursor) ?? null
    }
  }

  return counts
}

export function getCascaderIndeterminateFrom(
  counts: ReadonlyMap<string, number>,
  selected: readonly string[]
): Set<string> {
  const selectedSet = new Set(selected)
  const partial = new Set<string>()

  for (const [value, count] of counts) {
    if (count > 0 && !selectedSet.has(value)) partial.add(value)
  }

  return partial
}

export function getCascaderIndeterminate<T>(
  index: CascaderIndex<T>,
  selected: readonly string[]
): Set<string> {
  return getCascaderIndeterminateFrom(
    getCascaderSelectedDescendants(index, selected),
    selected
  )
}

export type CascaderCheckedStrategy = "all" | "parent" | "child"

export function getCascaderCheckedValues<T>(
  index: CascaderIndex<T>,
  selected: readonly string[],
  strategy: CascaderCheckedStrategy
): readonly string[] {
  if (strategy === "all") return selected

  const set = new Set(selected)
  if (strategy === "parent") {
    return selected.filter((value) => {
      const parent = index.parentOf.get(value)
      return parent == null || !set.has(parent)
    })
  }

  const withSelectedChild = new Set<string>()
  for (const value of selected) {
    if (index.hidden?.has(value)) continue
    const parent = index.parentOf.get(value)
    if (parent != null) withSelectedChild.add(parent)
  }
  return selected.filter((value) => !withSelectedChild.has(value))
}

export function findAmbiguousCascaderLabels<T>(
  nodes: readonly CascaderNode<T>[]
): Set<string> {
  const firstByLabel = new Map<string, string>()
  const ambiguous = new Set<string>()

  for (const node of nodes) {
    const first = firstByLabel.get(node.label)
    if (first === undefined) {
      firstByLabel.set(node.label, node.value)
      continue
    }
    ambiguous.add(node.value)
    ambiguous.add(first)
  }

  return ambiguous
}


const CASCADER_WARNED = new Set<string>()

export function warnCascaderOnce(key: string, message: string): void {
  if (process.env.NODE_ENV === "production") return
  if (CASCADER_WARNED.has(key)) return
  CASCADER_WARNED.add(key)
  console.warn(`[Cascader] ${message}`)
}

export function resetCascaderWarnings(): void {
  CASCADER_WARNED.clear()
}

export interface CascaderDataIssues {
  duplicates: string[]
  cycles: string[]
}

export function findCascaderDataIssues<T>(
  items: readonly CascaderNode<T>[] | undefined,
  getParent?: (node: CascaderNode<T>) => string | null | undefined
): CascaderDataIssues {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  const flat: CascaderNode<T>[] = []

  const visit = (nodes: readonly CascaderNode<T>[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node == null) continue
      if (seen.has(node.value)) duplicates.add(node.value)
      else seen.add(node.value)
      flat.push(node)
      if (node.children?.length) visit(node.children)
    }
  }
  visit(items)

  const cycles: string[] = []
  if (getParent) {
    const parentOf = new Map<string, string | null>()
    for (const node of flat) {
      if (parentOf.has(node.value)) continue
      const raw = getParent(node)
      parentOf.set(node.value, raw != null && seen.has(raw) ? raw : null)
    }
    for (const node of flat) {
      const walked = new Set<string>([node.value])
      let cursor = parentOf.get(node.value) ?? null
      while (cursor != null) {
        if (walked.has(cursor)) {
          cycles.push(node.value)
          break
        }
        walked.add(cursor)
        cursor = parentOf.get(cursor) ?? null
      }
    }
  }

  return { duplicates: Array.from(duplicates), cycles }
}