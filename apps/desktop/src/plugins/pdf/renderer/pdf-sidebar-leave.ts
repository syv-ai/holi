import { PDF_SIDEBAR_LEAVING } from './pdf-viewer-config'

const DOCKED = '[data-sidebar-id]:is(.border-l, .border-r)'

function isDocked(node: Node): node is Element {
  return node instanceof Element && node.matches(DOCKED)
}

function leaving(node: Node): boolean {
  return node instanceof Element && node.classList.contains(PDF_SIDEBAR_LEAVING)
}

export function playSidebarLeaves(records: readonly MutationRecord[]): void {
  for (const record of records) {
    const parent = record.target
    if ([...record.addedNodes].some((node) => isDocked(node) && !leaving(node))) {
      for (const child of [...parent.childNodes]) if (leaving(child)) (child as Element).remove()
    }
    for (const node of record.removedNodes) {
      if (!isDocked(node) || leaving(node) || !parent.isConnected) continue
      const stand = node.cloneNode(true) as Element
      stand.classList.add(PDF_SIDEBAR_LEAVING)
      stand.setAttribute('inert', '')
      stand.setAttribute('aria-hidden', 'true')
      const next = record.nextSibling?.parentNode === parent ? record.nextSibling : null
      parent.insertBefore(stand, next)
      const animations = typeof stand.getAnimations === 'function' ? stand.getAnimations() : []
      if (animations.length === 0) {
        stand.remove()
        continue
      }
      const done = () => stand.remove()
      Promise.all(animations.map((animation) => animation.finished)).then(done, done)
    }
  }
}
