import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { WebContents, WebFrameMain } from 'electron'
import { createHtmlPages } from '../src/main/html-page-lifetime'

const context = { owner: 7, remote: 'holi/vault', root: '/vault', path: 'one.html' }

function setup(isCurrent: () => boolean = () => true) {
  const contents = new EventEmitter()
  let frame: (WebFrameMain & { frameTreeNodeId: number }) | null = null
  const pages = createHtmlPages({
    frameFromId: (process, routing) => (process === 1 && routing === 12 ? frame : null),
  })
  pages.track(contents as unknown as WebContents, context.owner)
  const page = pages.acquire(context, isCurrent)
  const bytes = Buffer.from('<h1>served</h1>')
  const request = { url: page.url }
  pages.served({ request, nonce: page.nonce, bytes }, context.owner, 99)
  frame = Object.assign(new EventEmitter(), {
    frameTreeNodeId: 99,
    url: page.url,
    detached: false,
  }) as unknown as WebFrameMain & { frameTreeNodeId: number }
  return { contents, frame: () => frame, page, pages, bytes, request }
}

describe('HTML page lifetime', () => {
  it('publishes the retained served bytes only after native frame completion', () => {
    const state = setup()
    expect(state.pages.status(state.page.nonce, context)).toBeNull()
    state.contents.emit('did-frame-finish-load', {}, false, 1, 12)
    expect(state.pages.status(state.page.nonce, context)).toBe(
      createHash('sha256').update(state.bytes).digest('hex'),
    )
  })

  it('rejects stale, failed, hidden, and replayed publications', () => {
    const state = setup()
    state.frame()!.url = 'holi-page://vault/other.html'
    state.contents.emit('did-frame-finish-load', {}, false, 1, 12)
    expect(state.pages.status(state.page.nonce, context)).toBeNull()

    const hidden = setup()
    hidden.contents.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      frame: hidden.frame(),
    })
    hidden.contents.emit('did-frame-finish-load', {}, false, 1, 12)
    expect(hidden.pages.status(hidden.page.nonce, context)).toBeNull()

    let valid = true
    const notCurrent = setup(() => valid)
    valid = false
    notCurrent.contents.emit('did-frame-finish-load', {}, false, 1, 12)
    expect(notCurrent.pages.status(notCurrent.page.nonce, context)).toBeNull()
  })

  it('identifies current loading HTML and nested native input without granting a read receipt', () => {
    const state = setup()
    const frame = state.frame()!
    const child = {
      frameTreeNodeId: 100,
      parent: frame,
      detached: false,
      url: 'about:blank',
    } as unknown as WebFrameMain
    expect(state.pages.source(child, context.owner)).toMatchObject({
      path: 'one.html',
      nonce: state.page.nonce,
    })
    expect(state.pages.status(state.page.nonce, context)).toBeNull()
    expect(state.pages.source(child, 8)).toBeNull()
    frame.url = 'holi-page://vault/one.html?publication=other'
    expect(state.pages.source(child, context.owner)).toBeNull()
    frame.url = state.page.url
    expect(state.pages.source(child, context.owner)).toBeNull()
  })

  it('does not admit a second served response for an acquired URL', () => {
    const state = setup()
    state.pages.served(
      { request: state.request, nonce: state.page.nonce, bytes: Buffer.from('different') },
      context.owner,
      13,
    )
    state.contents.emit('did-frame-finish-load', {}, false, 1, 13)
    expect(state.pages.status(state.page.nonce, context)).toBeNull()
  })
})
