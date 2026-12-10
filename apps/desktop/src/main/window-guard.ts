import type { BrowserWindow } from 'electron'

/** @public */
export function isAllowedNavigation(loaded: string, next: string): boolean {
  let from: URL
  let to: URL
  try {
    from = new URL(loaded)
    to = new URL(next)
  } catch {
    return false
  }
  if (from.protocol === 'file:') return to.protocol === 'file:' && to.pathname === from.pathname
  return to.origin === from.origin
}

/** @public */
export function externalUrl(url: string): string | null {
  try {
    const { protocol } = new URL(url)
    return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:' ? url : null
  } catch {
    return null
  }
}

const schemeOf = (url: string): string => url.slice(0, Math.max(0, url.indexOf(':')))

/** @public */
export function appFrameExit(
  frameUrl: string,
  next: string,
  frameSchemes: ReadonlySet<string>,
): { open: string | null } | null {
  const scheme = schemeOf(frameUrl)
  if (!frameSchemes.has(scheme) || schemeOf(next) === scheme) return null
  return { open: externalUrl(next) }
}

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** @public */
export function originFrameExit(
  frameUrl: string,
  next: string,
  frameOrigins: ReadonlySet<string>,
): { open: string | null } | null {
  const origin = originOf(frameUrl)
  if (origin === null || !frameOrigins.has(origin) || originOf(next) === origin) return null
  return { open: externalUrl(next) }
}

export function guardNavigation(
  win: BrowserWindow,
  loaded: string,
  openExternal: (url: string) => void,
  frameSchemes: ReadonlySet<string>,
  frameOrigins: ReadonlySet<string> = new Set(),
): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const external = externalUrl(url)
    if (external !== null) openExternal(external)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (isAllowedNavigation(loaded, url)) return
    event.preventDefault()
  })
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    const from = event.frame?.url ?? ''
    const exit =
      appFrameExit(from, event.url, frameSchemes) ?? originFrameExit(from, event.url, frameOrigins)
    if (exit === null) return
    event.preventDefault()
    if (exit.open !== null) openExternal(exit.open)
  })
}
