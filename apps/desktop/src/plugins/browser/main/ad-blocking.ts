import { FiltersEngine, Request } from '@ghostery/adblocker'
import type { OnBeforeRequestListenerDetails, Session } from 'electron'
import EASYLIST from './filters/easylist.txt?raw'

let blocker: FiltersEngine | null = null
const installed = new WeakSet<object>()

const engine = (): FiltersEngine => {
  if (blocker === null) {
    blocker = FiltersEngine.parse(EASYLIST, {
      loadCosmeticFilters: false,
      loadExtendedSelectors: false,
      loadGenericCosmeticsFilters: false,
    })
  }
  return blocker
}

const resourceTypes = {
  mainFrame: 'main_frame',
  subFrame: 'sub_frame',
  stylesheet: 'stylesheet',
  script: 'script',
  image: 'image',
  font: 'font',
  object: 'object',
  xhr: 'xmlhttprequest',
  ping: 'ping',
  cspReport: 'csp_report',
  media: 'media',
  webSocket: 'websocket',
  other: 'other',
} as const

function sourceUrl(details: OnBeforeRequestListenerDetails): string {
  const networkUrl = (value: string): string => {
    const url = value.startsWith('blob:') ? value.slice(5) : value
    return url.toLowerCase().startsWith('http://') || url.toLowerCase().startsWith('https://')
      ? url
      : ''
  }
  try {
    let frame = details.frame
    if (details.resourceType === 'subFrame') frame = frame?.parent ?? null
    if (details.resourceType === 'mainFrame' && networkUrl(details.referrer))
      return details.referrer
    while (frame && !frame.isDestroyed()) {
      const url = networkUrl(frame.url)
      if (url) return url
      frame = frame.parent
    }
  } catch {
    return networkUrl(details.referrer ?? '')
  }
  return networkUrl(details.referrer ?? '')
}

export function installBrowserAdBlocking(session: Session): void {
  if (installed.has(session)) return
  const filterEngine = engine()
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let cancel = false
    try {
      const result = filterEngine.match(
        Request.fromRawDetails({
          requestId: String(details.id),
          tabId: details.webContentsId ?? -1,
          url: details.url,
          sourceUrl: sourceUrl(details),
          type: resourceTypes[details.resourceType] ?? 'other',
        }),
      )
      cancel = result.match
    } catch {
      cancel = false
    }
    callback({ cancel })
  })
  installed.add(session)
}
