import React from 'react'
import { createRoot } from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'

export * from 'react'
export { React, createRoot }
export const Fragment = jsxRuntime.Fragment
export const jsx = jsxRuntime.jsx
export const jsxs = jsxRuntime.jsxs
export default React

export function mount(Graph: React.ComponentType, container: Element) {
  createRoot(container).render(React.createElement(Graph))
}
