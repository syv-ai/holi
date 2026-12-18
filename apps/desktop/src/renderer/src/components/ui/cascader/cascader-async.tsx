"use client"
// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)

import * as React from "react"
import { useCascaderState } from "@/components/ui/cascader/cascader-context"
import {
  CASCADER_ROOT_KEY,
  isCascaderMoreNode,
} from "@/components/ui/cascader/cascader-lib"
import type {
  CascaderIndex,
  CascaderLoadContext,
  CascaderLoadReason,
  CascaderLoadResult,
  CascaderLoadState,
  CascaderNode,
  CascaderSearchContext,
} from "@/components/ui/cascader/cascader-types"



export type CascaderGetChildren<T = unknown> = (
  node: CascaderNode<T> | null,
  context: CascaderLoadContext
) =>
  | CascaderNode<T>[]
  | CascaderLoadResult<T>
  | Promise<CascaderNode<T>[] | CascaderLoadResult<T>>

export type CascaderOnSearch<T = unknown> = (
  query: string,
  context: CascaderSearchContext
) =>
  | CascaderNode<T>[]
  | CascaderLoadResult<T>
  | Promise<CascaderNode<T>[] | CascaderLoadResult<T>>

export type CascaderResolveValue<T = unknown> = (
  value: string,
  context: CascaderLoadContext
) => CascaderNode<T>[] | Promise<CascaderNode<T>[]>

export interface CascaderLoaderStore<T = unknown> {
  pages: Map<string, CascaderNode<T>[]>
  states: Map<string, CascaderLoadState>
  detached: Map<string, CascaderNode<T>>
  links: Map<string, string>
}

export interface UseCascaderLoaderOptions<T = unknown> {
  base: CascaderIndex<T>
  getChildren?: CascaderGetChildren<T>
  onSearch?: CascaderOnSearch<T>
  resolveValue?: CascaderResolveValue<T>
  searchDebounce?: number
  loadKey?: unknown
  prefetch?: boolean
  onLoadError?: (
    error: unknown,
    context: { parent: string | null; reason: string }
  ) => void
  enabled: boolean
  query: string
  levels: string[]
  path: string[]
  values: string[]
}

export interface CascaderLoader<T = unknown> {
  active: boolean
  store: CascaderLoaderStore<T>
  states: ReadonlyMap<string, CascaderLoadState>
  searchResults: CascaderNode<T>[] | null
  searchState: CascaderLoadState | null
  ensureLevel: (parentKey: string, reason: CascaderLoadReason) => void
  loadMore: (parentKey: string) => void
  retryLevel: (parentKey: string) => void
  retrySearch: () => void
  prefetchNode: (node: CascaderNode<T> | null | undefined) => void
  invalidateLevel: (value: string | null) => void
}


const PREFETCH_DELAY = 150

const SEARCH_KEY = "\u0000search"
const RESOLVE_PREFIX = "\u0000resolve:"

const NO_STATE: CascaderLoadState = {
  loading: false,
  error: false,
  hasMore: false,
}

const NO_RESULTS: CascaderNode<never>[] = []

function createStore<T>(): CascaderLoaderStore<T> {
  return {
    pages: new Map(),
    states: new Map(),
    detached: new Map(),
    links: new Map(),
  }
}

function sameLoadState(a: CascaderLoadState, b: CascaderLoadState): boolean {
  return (
    a.loading === b.loading &&
    a.error === b.error &&
    a.hasMore === b.hasMore &&
    a.cursor === b.cursor
  )
}


function withLoadState<T>(
  store: CascaderLoaderStore<T>,
  key: string,
  update: (state: CascaderLoadState) => CascaderLoadState
): CascaderLoaderStore<T> {
  const current = store.states.get(key) ?? NO_STATE
  const next = update(current)
  if (store.states.has(key) && sameLoadState(current, next)) return store
  const states = new Map(store.states)
  states.set(key, next)
  return { ...store, states }
}

function withPage<T>(
  store: CascaderLoaderStore<T>,
  key: string,
  items: readonly CascaderNode<T>[],
  options: { append: boolean; hasMore: boolean; cursor?: string }
): CascaderLoaderStore<T> {
  const previous = options.append ? (store.pages.get(key) ?? []) : []
  const seen = new Set(previous.map((node) => node.value))
  const merged = previous.slice()
  for (const item of items) {
    if (seen.has(item.value)) continue
    seen.add(item.value)
    merged.push(item)
  }

  const pages = new Map(store.pages)
  pages.set(key, merged)
  const states = new Map(store.states)
  states.set(key, {
    loading: false,
    error: false,
    hasMore: options.hasMore,
    cursor: options.cursor,
  })
  return { ...store, pages, states }
}

function withDetached<T>(
  store: CascaderLoaderStore<T>,
  items: readonly CascaderNode<T>[]
): CascaderLoaderStore<T> {
  let detached: Map<string, CascaderNode<T>> | null = null
  for (const item of items) {
    if (store.detached.get(item.value) === item) continue
    detached = detached ?? new Map(store.detached)
    detached.set(item.value, item)
  }
  if (!detached) return store
  return { ...store, detached }
}

function withChain<T>(
  store: CascaderLoaderStore<T>,
  chain: readonly CascaderNode<T>[]
): CascaderLoaderStore<T> {
  if (chain.length === 0) return store
  const detached = new Map(store.detached)
  const links = new Map(store.links)
  let parentKey = CASCADER_ROOT_KEY

  for (const node of chain) {
    detached.set(node.value, node)
    links.set(node.value, parentKey)
    parentKey = node.value
  }

  return { ...store, detached, links }
}


interface CascaderLoaderLatest<T> {
  base: CascaderIndex<T>
  store: CascaderLoaderStore<T>
  getChildren?: CascaderGetChildren<T>
  onSearch?: CascaderOnSearch<T>
  resolveValue?: CascaderResolveValue<T>
  onLoadError?: (
    error: unknown,
    context: { parent: string | null; reason: string }
  ) => void
  prefetch: boolean
  path: string[]
  query: string
}

interface CascaderSearchSlice<T> {
  query: string
  results: CascaderNode<T>[]
  loading: boolean
  error: boolean
}

export function useCascaderLoader<T = unknown>({
  base,
  getChildren,
  onSearch,
  resolveValue,
  searchDebounce = 250,
  loadKey,
  prefetch = false,
  onLoadError,
  enabled,
  query,
  levels,
  path,
  values,
}: UseCascaderLoaderOptions<T>): CascaderLoader<T> {
  const [store, setStore] = React.useState<CascaderLoaderStore<T>>(createStore)
  const [search, setSearch] = React.useState<CascaderSearchSlice<T> | null>(
    null
  )

  const latest = React.useRef<CascaderLoaderLatest<T>>({
    base,
    store,
    getChildren,
    onSearch,
    resolveValue,
    onLoadError,
    prefetch,
    path,
    query,
  })

  React.useEffect(() => {
    latest.current = {
      base,
      store,
      getChildren,
      onSearch,
      resolveValue,
      onLoadError,
      prefetch,
      path,
      query,
    }
  })

  const controllers = React.useRef(new Map<string, AbortController>())
  const requestIds = React.useRef(new Map<string, number>())
  const inflight = React.useRef(new Map<string, string>())
  const moreLatch = React.useRef(new Map<string, string>())
  const attempted = React.useRef(new Set<string>())
  const failed = React.useRef(new Set<string>())
  const known = React.useRef(new Map<string, CascaderNode<T>>())
  const timers = React.useRef<{
    prefetch: ReturnType<typeof setTimeout> | null
  }>({ prefetch: null })
  const epoch = React.useRef(0)

  const remember = React.useCallback((nodes: readonly CascaderNode<T>[]) => {
    const map = known.current
    const walk = (list: readonly CascaderNode<T>[]) => {
      for (const node of list) {
        map.set(node.value, node)
        if (node.children?.length) walk(node.children)
      }
    }
    walk(nodes)
  }, [])

  const abortKey = React.useCallback((key: string) => {
    const controller = controllers.current.get(key)
    if (!controller) return
    controllers.current.delete(key)
    inflight.current.delete(key)
    controller.abort()
  }, [])


  const runLoad = React.useCallback(
    (
      key: string,
      reason: CascaderLoadReason,
      cursor: string | undefined,
      append: boolean
    ) => {
      const { getChildren: loader, base: currentBase } = latest.current
      if (!loader) return

      const signature = `${append ? "1" : "0"}:${cursor ?? ""}`
      if (inflight.current.get(key) === signature) return

      abortKey(key)
      const controller = new AbortController()
      controllers.current.set(key, controller)
      inflight.current.set(key, signature)

      const requestId = (requestIds.current.get(key) ?? 0) + 1
      requestIds.current.set(key, requestId)
      const startEpoch = epoch.current

      const node =
        key === CASCADER_ROOT_KEY
          ? null
          : (currentBase.byValue.get(key) ??
            known.current.get(key) ?? { value: key, label: key })

      setStore((prev) =>
        withLoadState(prev, key, (state) => ({
          ...state,
          loading: true,
          error: false,
        }))
      )

      const settle = () => {
        if (inflight.current.get(key) === signature)
          inflight.current.delete(key)
        if (controllers.current.get(key) === controller) {
          controllers.current.delete(key)
        }
      }

      const stale = () =>
        controller.signal.aborted ||
        startEpoch !== epoch.current ||
        requestId !== requestIds.current.get(key)

      Promise.resolve()
        .then(() => loader(node, { signal: controller.signal, cursor, reason }))
        .then((result) => {
          settle()
          if (stale()) return
          const items = Array.isArray(result) ? result : result.items
          const nextCursor = Array.isArray(result)
            ? undefined
            : result.nextCursor
          const hasMore = Array.isArray(result)
            ? false
            : (result.hasMore ?? nextCursor != null)

          if (!append) moreLatch.current.delete(key)
          remember(items)
          setStore((prev) =>
            withPage(prev, key, items, { append, hasMore, cursor: nextCursor })
          )
        })
        .catch((error: unknown) => {
          settle()
          if (stale()) return
          setStore((prev) =>
            withLoadState(prev, key, (state) => ({
              ...state,
              loading: false,
              error: true,
            }))
          )
          latest.current.onLoadError?.(error, {
            parent: key === CASCADER_ROOT_KEY ? null : key,
            reason,
          })
        })
    },
    [abortKey, remember]
  )

  const ensureLevel = React.useCallback(
    (key: string, reason: CascaderLoadReason) => {
      const {
        getChildren: loader,
        store: current,
        base: index,
      } = latest.current
      if (!loader) return
      if (current.states.has(key)) return
      if (index.childrenOf.has(key)) return
      runLoad(key, reason, undefined, false)
    },
    [runLoad]
  )

  const loadMore = React.useCallback(
    (key: string) => {
      const { getChildren: loader, store: current } = latest.current
      if (!loader) return
      const state = current.states.get(key)
      if (!state || state.loading || !state.hasMore) return

      const loaded = current.pages.get(key)?.length ?? 0
      const signature = `${loaded}:${state.cursor ?? ""}`
      if (moreLatch.current.get(key) === signature) return
      moreLatch.current.set(key, signature)

      runLoad(key, "more", state.cursor, true)
    },
    [runLoad]
  )

  const retryLevel = React.useCallback(
    (key: string) => {
      const { getChildren: loader, store: current } = latest.current
      if (!loader) return
      const state = current.states.get(key)
      if (!state?.error) return

      const loaded = current.pages.get(key)?.length ?? 0
      moreLatch.current.delete(key)
      runLoad(key, "retry", loaded > 0 ? state.cursor : undefined, loaded > 0)
    },
    [runLoad]
  )

  const invalidateLevel = React.useCallback(
    (value: string | null) => {
      const key = value ?? CASCADER_ROOT_KEY
      abortKey(key)
      requestIds.current.set(key, (requestIds.current.get(key) ?? 0) + 1)
      moreLatch.current.delete(key)
      setStore((prev) => {
        if (!prev.states.has(key) && !prev.pages.has(key)) return prev
        const states = new Map(prev.states)
        states.delete(key)
        const pages = new Map(prev.pages)
        pages.delete(key)
        return { ...prev, pages, states }
      })
    },
    [abortKey]
  )

  const prefetchNode = React.useCallback(
    (node: CascaderNode<T> | null | undefined) => {
      const {
        prefetch: on,
        getChildren: loader,
        store: current,
      } = latest.current
      if (!on || !loader || !node) return
      if (isCascaderMoreNode(node)) return
      if (!node.hasChildren) return
      if (current.states.has(node.value)) return

      const holder = timers.current
      if (holder.prefetch) clearTimeout(holder.prefetch)
      holder.prefetch = setTimeout(() => {
        holder.prefetch = null
        ensureLevel(node.value, "prefetch")
      }, PREFETCH_DELAY)
    },
    [ensureLevel]
  )


  const runSearch = React.useCallback(
    (text: string) => {
      const { onSearch: searcher, path: currentPath } = latest.current
      if (!searcher) return

      abortKey(SEARCH_KEY)
      const controller = new AbortController()
      controllers.current.set(SEARCH_KEY, controller)
      const requestId = (requestIds.current.get(SEARCH_KEY) ?? 0) + 1
      requestIds.current.set(SEARCH_KEY, requestId)
      const startEpoch = epoch.current

      setSearch((prev) => ({
        query: text,
        results: prev?.results ?? [],
        loading: true,
        error: false,
      }))

      const settle = () => {
        if (controllers.current.get(SEARCH_KEY) === controller) {
          controllers.current.delete(SEARCH_KEY)
        }
      }
      const stale = () =>
        controller.signal.aborted ||
        startEpoch !== epoch.current ||
        requestId !== requestIds.current.get(SEARCH_KEY)

      Promise.resolve()
        .then(() =>
          searcher(text, { signal: controller.signal, path: currentPath })
        )
        .then((result) => {
          settle()
          if (stale()) return
          const items = Array.isArray(result) ? result : result.items
          remember(items)
          setStore((prev) => withDetached(prev, items))
          setSearch({
            query: text,
            results: items,
            loading: false,
            error: false,
          })
        })
        .catch((error: unknown) => {
          settle()
          if (stale()) return
          setSearch((prev) => ({
            query: text,
            results: prev?.results ?? [],
            loading: false,
            error: true,
          }))
          latest.current.onLoadError?.(error, {
            parent: null,
            reason: "search",
          })
        })
    },
    [abortKey, remember]
  )

  const retrySearch = React.useCallback(() => {
    const text = latest.current.query.trim()
    if (text) runSearch(text)
  }, [runSearch])


  const runResolve = React.useCallback(
    (value: string) => {
      const { resolveValue: resolver } = latest.current
      if (!resolver) return

      const key = `${RESOLVE_PREFIX}${value}`
      abortKey(key)
      const controller = new AbortController()
      controllers.current.set(key, controller)
      const startEpoch = epoch.current

      const settle = () => {
        if (controllers.current.get(key) === controller) {
          controllers.current.delete(key)
        }
      }

      Promise.resolve()
        .then(() =>
          resolver(value, { signal: controller.signal, reason: "resolve" })
        )
        .then((chain) => {
          settle()
          if (controller.signal.aborted || startEpoch !== epoch.current) return
          if (!chain?.length) return
          remember(chain)
          setStore((prev) => withChain(prev, chain))
        })
        .catch((error: unknown) => {
          const live = controllers.current.get(key) === controller
          settle()
          if (live) failed.current.add(value)
          if (controller.signal.aborted || startEpoch !== epoch.current) return
          latest.current.onLoadError?.(error, {
            parent: null,
            reason: "resolve",
          })
        })
    },
    [abortKey, remember]
  )


  const cancelPanel = React.useCallback(() => {
    const keys = Array.from(controllers.current.keys()).filter(
      (key) => !key.startsWith(RESOLVE_PREFIX)
    )
    for (const key of keys) {
      controllers.current.get(key)?.abort()
      controllers.current.delete(key)
    }
    inflight.current.clear()

    const holder = timers.current
    if (holder.prefetch) {
      clearTimeout(holder.prefetch)
      holder.prefetch = null
    }
    if (keys.length === 0) return

    setStore((prev) => {
      let states: Map<string, CascaderLoadState> | null = null
      for (const key of keys) {
        const state = prev.states.get(key)
        if (!state?.loading) continue
        states = states ?? new Map(prev.states)
        if ((prev.pages.get(key)?.length ?? 0) > 0) {
          states.set(key, { ...state, loading: false })
        } else {
          states.delete(key)
        }
      }
      return states ? { ...prev, states } : prev
    })
    setSearch((prev) => (prev?.loading ? { ...prev, loading: false } : prev))
  }, [])

  const loadKeyRef = React.useRef<{ key: unknown } | null>(null)
  React.useEffect(() => {
    const previous = loadKeyRef.current
    loadKeyRef.current = { key: loadKey }
    if (!previous || Object.is(previous.key, loadKey)) return

    epoch.current += 1
    for (const controller of controllers.current.values()) controller.abort()
    controllers.current.clear()
    inflight.current.clear()
    moreLatch.current.clear()
    attempted.current.clear()
    failed.current.clear()
    known.current.clear()

    const holder = timers.current
    if (holder.prefetch) {
      clearTimeout(holder.prefetch)
      holder.prefetch = null
    }

    setStore(createStore)
    setSearch(null)
  }, [loadKey])

  React.useEffect(() => {
    if (enabled) return
    if (controllers.current.size === 0) return
    cancelPanel()
  }, [enabled, cancelPanel])

  React.useEffect(() => {
    const active = controllers.current
    const holder = timers.current
    const pending = inflight.current
    const ids = requestIds.current
    const tried = attempted.current
    const parked = failed.current
    return () => {
      for (const controller of active.values()) controller.abort()
      active.clear()
      pending.clear()
      ids.clear()
      tried.clear()
      parked.clear()
      if (holder.prefetch) clearTimeout(holder.prefetch)
    }
  }, [])


  const hasLoader = typeof getChildren === "function"
  const hasSearch = typeof onSearch === "function"
  const hasResolve = typeof resolveValue === "function"
  const trimmed = query.trim()

  const levelsKey = JSON.stringify(levels)
  const valuesKey = JSON.stringify(values)

  React.useEffect(() => {
    if (!enabled || !hasLoader) return
    for (const key of levels) ensureLevel(key, "level")
  }, [enabled, hasLoader, levelsKey, store, ensureLevel])

  React.useEffect(() => {
    if (!hasSearch) return undefined
    if (!enabled || !trimmed) {
      abortKey(SEARCH_KEY)
      setSearch((prev) => (prev === null ? prev : null))
      return undefined
    }
    const timer = setTimeout(() => runSearch(trimmed), searchDebounce)
    return () => {
      clearTimeout(timer)
      abortKey(SEARCH_KEY)
    }
  }, [hasSearch, enabled, trimmed, searchDebounce, abortKey, runSearch])

  React.useEffect(() => {
    if (!enabled || failed.current.size === 0) return
    for (const value of failed.current) attempted.current.delete(value)
    failed.current.clear()
  }, [enabled])

  React.useEffect(() => {
    if (!hasResolve) return
    for (const value of values) {
      if (!value) continue
      if (attempted.current.has(value)) continue
      if (base.byValue.has(value) || known.current.has(value)) continue
      attempted.current.add(value)
      runResolve(value)
    }
  }, [enabled, hasResolve, valuesKey, base, runResolve, loadKey])


  const searchResults = React.useMemo(() => {
    if (!hasSearch || !trimmed) return null
    if (!search || search.query !== trimmed) {
      return NO_RESULTS as CascaderNode<T>[]
    }
    return search.results
  }, [hasSearch, trimmed, search])

  const searchState = React.useMemo<CascaderLoadState | null>(() => {
    if (!hasSearch || !trimmed) return null
    const settled = search?.query === trimmed
    return {
      loading: !settled || !!search?.loading,
      error: settled && !!search?.error,
      hasMore: false,
    }
  }, [hasSearch, trimmed, search])

  return React.useMemo(
    () => ({
      active: hasLoader,
      store,
      states: store.states,
      searchResults,
      searchState,
      ensureLevel,
      loadMore,
      retryLevel,
      retrySearch,
      invalidateLevel,
      prefetchNode,
    }),
    [
      hasLoader,
      store,
      searchResults,
      searchState,
      ensureLevel,
      loadMore,
      retryLevel,
      retrySearch,
      invalidateLevel,
      prefetchNode,
    ]
  )
}


export function useCascaderLoadState(
  parent?: string | null
): CascaderLoadState | null {
  const { loadStates } = useCascaderState()
  return loadStates.get(parent ?? CASCADER_ROOT_KEY) ?? null
}