import type { BrowserWindow } from 'electron'
import { captureRendererDocument } from './mdx-document-lifetime'

export function captureOpenPresentation<
  W extends Pick<BrowserWindow, 'isDestroyed' | 'webContents'>,
>(window: W, lease: () => boolean): () => boolean {
  const contents = window.webContents
  const documentCurrent = captureRendererDocument(contents)
  return () => !window.isDestroyed() && !contents.isDestroyed() && documentCurrent() && lease()
}
