import type { WebContents, WebFrameMain } from 'electron'
import { createHtmlPublications, type HtmlPublicationContext } from './vault/html-publications'

type RecordState = {
  context: HtmlPublicationContext
  current: () => boolean
  url: string
  bytes: Uint8Array | null
  frameId: number | null
  frame: WebFrameMain | null
}

export function createHtmlPages({
  frameFromId,
}: {
  frameFromId: (processId: number, routingId: number) => WebFrameMain | null
}) {
  const publications = createHtmlPublications()
  const records = new Map<string, RecordState>()
  const frames = new Map<number, string>()
  const tracked = new WeakSet<WebContents>()

  function retire(nonce: string): void {
    const record = records.get(nonce)
    if (!record) return
    if (record.frameId !== null && frames.get(record.frameId) === nonce)
      frames.delete(record.frameId)
    publications.release(nonce)
    records.delete(nonce)
  }

  function retireOwner(owner: number): void {
    for (const [nonce, record] of records) if (record.context.owner === owner) retire(nonce)
  }

  function current(nonce: string, record: RecordState): boolean {
    try {
      if (
        record.current() &&
        (!record.frame || (!record.frame.detached && record.frame.url === record.url))
      )
        return true
    } catch {}
    retire(nonce)
    return false
  }

  function invalidateFrame(frameId: number): void {
    const nonce = frames.get(frameId)
    if (nonce) retire(nonce)
  }

  return {
    source(
      frame: WebFrameMain | null,
      owner: number,
    ): Readonly<HtmlPublicationContext & { nonce: string }> | null {
      try {
        for (let ancestor = frame; ancestor; ancestor = ancestor.parent) {
          if (ancestor.detached) return null
          const nonce = frames.get(ancestor.frameTreeNodeId)
          const record = nonce ? records.get(nonce) : undefined
          if (!nonce || !record) continue
          if (record.context.owner !== owner) return null
          if (ancestor.url !== record.url || !current(nonce, record)) {
            retire(nonce)
            return null
          }
          record.frame = ancestor
          return { ...record.context, nonce }
        }
      } catch {}
      return null
    },
    acquire(context: HtmlPublicationContext, valid: () => boolean) {
      const publication = publications.acquire(context)
      records.set(publication.nonce, {
        context,
        current: valid,
        url: publication.url,
        bytes: null,
        frameId: null,
        frame: null,
      })
      return publication
    },
    status(nonce: string, context: HtmlPublicationContext): string | null {
      const record = records.get(nonce)
      return record && current(nonce, record) ? publications.status(nonce, context) : null
    },
    release: retire,
    served(
      { request, nonce, bytes }: { request: { url: string }; nonce: string; bytes: Uint8Array },
      owner: number,
      frameId: number,
    ): void {
      const record = records.get(nonce)
      if (
        !record ||
        record.context.owner !== owner ||
        request.url !== record.url ||
        !current(nonce, record)
      )
        return
      if (record.frameId !== null || !publications.admit(nonce, owner, frameId)) {
        retire(nonce)
        return
      }
      record.frameId = frameId
      record.bytes = Buffer.from(bytes)
      frames.set(frameId, nonce)
    },
    track(contents: WebContents, owner: number): void {
      if (tracked.has(contents)) return
      tracked.add(contents)
      contents.on('did-frame-finish-load', (_event, isMainFrame, processId, routingId) => {
        if (isMainFrame) return
        const frame = frameFromId(processId, routingId)
        if (!frame) return
        const nonce = frames.get(frame.frameTreeNodeId)
        const record = nonce ? records.get(nonce) : undefined
        if (!nonce || !record || record.context.owner !== owner || record.bytes === null) return
        try {
          if (frame.detached || frame.url !== record.url || !current(nonce, record)) {
            retire(nonce)
            return
          }
          record.frame = frame
          if (!publications.finish(nonce, frame.frameTreeNodeId, record.bytes)) {
            retire(nonce)
            return
          }
          record.bytes = null
        } catch {
          retire(nonce)
        }
      })
      contents.on('did-start-navigation', (details) => {
        if (details.isSameDocument) return
        if (details.isMainFrame) retireOwner(owner)
        else if (details.frame) invalidateFrame(details.frame.frameTreeNodeId)
      })
      const failed = (
        _event: unknown,
        _code: number,
        _description: string,
        url: string,
        isMainFrame: boolean,
      ) => {
        if (isMainFrame) {
          retireOwner(owner)
          return
        }
        for (const [nonce, record] of records)
          if (record.context.owner === owner && record.url === url) retire(nonce)
      }
      contents.on('did-fail-load', failed)
      contents.on('did-fail-provisional-load', failed)
      contents.on('render-process-gone', () => retireOwner(owner))
      contents.on('destroyed', () => retireOwner(owner))
    },
  }
}
