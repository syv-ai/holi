import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'

export { React, createRoot }
export const {
  Activity,
  Children,
  Component,
  Fragment,
  Profiler,
  PureComponent,
  StrictMode,
  Suspense,
  cache,
  cacheSignal,
  cloneElement,
  createContext,
  createElement,
  createRef,
  forwardRef,
  isValidElement,
  lazy,
  memo,
  startTransition,
  use,
  useActionState,
  useCallback,
  useContext,
  useDebugValue,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  version,
} = React
export const jsx = jsxRuntime.jsx
export const jsxs = jsxRuntime.jsxs
export default React

export async function settle(): Promise<boolean> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  flushSync(() => {})
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  return true
}

export function mount(Graph: React.ComponentType, container: Element): boolean {
  let committed = false
  let failed = false
  function InitialRender() {
    useLayoutEffect(() => {
      committed = true
    }, [])
    return createElement(Graph)
  }
  const root = createRoot(container, {
    onUncaughtError(error) {
      failed = true
      if (committed) throw error
    },
  })
  flushSync(() => root.render(createElement(InitialRender)))
  return committed && !failed
}
