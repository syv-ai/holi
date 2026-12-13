import { FiltersEngine, Request } from '@ghostery/adblocker'
import type { Session } from 'electron'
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

export function installBrowserAdBlocking(session: Session): void {
  if (installed.has(session)) return
  const filterEngine = engine()
  installed.add(session)
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    let completed = false
    const respond = (response: { cancel: boolean }): void => {
      if (completed) return
      completed = true
      callback(response)
    }
    try {
      const frame = details.frame
      const sourceUrl = frame && !frame.isDestroyed() ? frame.url : details.referrer
      const result = filterEngine.match(
        Request.fromRawDetails({
          requestId: String(details.id),
          tabId: details.webContentsId ?? -1,
          url: details.url,
          sourceUrl,
          type: resourceTypes[details.resourceType],
        }),
      )
      respond({ cancel: result.match })
    } catch {
      respond({ cancel: false })
    }
  })
}
