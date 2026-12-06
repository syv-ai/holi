import React from 'react'
import { createRoot } from 'react-dom/client'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'

export { React, Fragment, jsx, jsxs, createRoot }
export default React
export function mount(element: React.ReactNode, container: Element) {
  createRoot(container).render(element)
}
