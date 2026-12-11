import type { WebContents } from 'electron'

export function trackMdxDocument(
  contents: Pick<WebContents, 'on'>,
  retire: (retireDocument: boolean) => void,
): () => boolean {
  let ready = false
  const discard = () => {
    ready = false
    retire(true)
  }
  discard()
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) retire(false)
  })
  contents.on('did-navigate', () => {
    discard()
    ready = true
  })
  contents.on('did-fail-provisional-load', (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame) discard()
  })
  contents.on('render-process-gone', discard)
  contents.on('destroyed', discard)
  return () => ready
}
