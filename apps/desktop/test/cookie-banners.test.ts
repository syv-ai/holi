import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { createCookieBanners } from '../src/plugins/browser/main/cookie-banners'

function fixture() {
  const events = new EventEmitter()
  let attached = false
  let nextIdentifier = 0
  const commands: { method: string; params?: object; sessionId?: string }[] = []
  const debuggerClient = Object.assign(events, {
    isAttached: () => attached,
    attach: vi.fn(() => {
      attached = true
    }),
    detach: vi.fn(() => {
      attached = false
      events.emit('detach')
    }),
    sendCommand: vi.fn(async (method: string, params?: object, sessionId?: string) => {
      commands.push({ method, params, sessionId })
      if (method === 'Page.addScriptToEvaluateOnNewDocument')
        return { identifier: String(++nextIdentifier) }
      return {}
    }),
  })
  return {
    contents: { debugger: debuggerClient } as unknown as WebContents,
    events,
    commands,
  }
}

describe('native cookie banner installation', () => {
  it('installs per native target and removes registrations and live isolated worlds', async () => {
    const { contents, events, commands } = fixture()
    const banners = createCookieBanners(contents, 'trusted isolated script')
    await banners.ready
    const rootRegistration = commands.find(
      ({ method }) => method === 'Page.addScriptToEvaluateOnNewDocument',
    )!
    expect(rootRegistration).toBeDefined()
    expect(rootRegistration.params).toMatchObject({
      source: 'trusted isolated script',
      worldName: 'holi-cookie-banners',
      runImmediately: true,
    })
    events.emit('message', {}, 'Target.attachedToTarget', {
      sessionId: 'iframe-session',
      targetInfo: { type: 'iframe' },
    })
    await vi.waitFor(() =>
      expect(
        commands.some(
          ({ method, sessionId }) =>
            method === 'Page.addScriptToEvaluateOnNewDocument' && sessionId === 'iframe-session',
        ),
      ).toBe(true),
    )
    events.emit(
      'message',
      {},
      'Runtime.executionContextCreated',
      { context: { id: 8, uniqueId: 'isolated-world', name: 'holi-cookie-banners' } },
      'iframe-session',
    )
    await banners.dispose()
    expect(
      commands.some(
        ({ method, params, sessionId }) =>
          method === 'Page.removeScriptToEvaluateOnNewDocument' &&
          sessionId === 'iframe-session' &&
          params &&
          'identifier' in params,
      ),
    ).toBe(true)
    expect(
      commands.some(
        ({ method, params, sessionId }) =>
          method === 'Runtime.evaluate' &&
          sessionId === 'iframe-session' &&
          params &&
          'uniqueContextId' in params &&
          params.uniqueContextId === 'isolated-world',
      ),
    ).toBe(true)
  })
})
