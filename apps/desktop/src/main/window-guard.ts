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
  openCommunityLink?: (url: string, isCurrent: () => boolean) => void,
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
    const community = originFrameExit(from, event.url, frameOrigins)
    const exit = appFrameExit(from, event.url, frameSchemes) ?? community
    if (exit === null) return
    event.preventDefault()
    if (exit.open === null) return
    if (community !== null && openCommunityLink !== undefined) {
      const frame = event.frame
      const origin = originOf(from)
      openCommunityLink(exit.open, () => {
        try {
          return (
            frame !== undefined &&
            frame !== null &&
            !frame.detached &&
            frame.url === from &&
            origin !== null &&
            frameOrigins.has(origin)
          )
        } catch {
          return false
        }
      })
    } else openExternal(exit.open)
  })
}
