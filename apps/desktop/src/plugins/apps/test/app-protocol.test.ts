import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { THEME_TOKENS } from '@holi/shared'
import { APP_METHODS } from '../shared/bridge'
import { appHost } from '../shared/bundle'
import { appBaseTokens, missingBaseTokens } from '../main/tokens'
import { APP_HINTS_JS, BRIDGE_JS, COMMAND_JS } from '../main/bridge-script'
import {
  appFileAbsPath,
  appHeadHtml,
  servableAppFile,
  injectAppHead,
  parseAppUrl,
} from '../main/protocol'

const ROOT = '/vault/root'
const BUNDLE = 'Finance/Budget.app'
const APP = `${ROOT}${sep}Finance${sep}Budget.app`
const HOST = appHost(BUNDLE)

describe('parseAppUrl', () => {
  it('reads the bundle off the HOST and the file off the path', () => {
    expect(parseAppUrl(`holi-app://${HOST}/index.html`)).toMatchObject({
      bundle: BUNDLE,
      rel: 'index.html',
    })
    expect(parseAppUrl(`holi-app://${HOST}/sub/app.js`)).toMatchObject({
      bundle: BUNDLE,
      rel: 'sub/app.js',
    })
  })

  it('reads the colour mode off the query, dark when absent or unknown', () => {
    expect(parseAppUrl(`holi-app://${HOST}/index.html?mode=light`)?.mode).toBe('light')
    expect(parseAppUrl(`holi-app://${HOST}/index.html?mode=dark`)?.mode).toBe('dark')
    expect(parseAppUrl(`holi-app://${HOST}/index.html`)?.mode).toBe('dark')
    expect(parseAppUrl(`holi-app://${HOST}/index.html?mode=pink`)?.mode).toBe('dark')
  })

  it('treats a bare host as the entry document', () => {
    expect(parseAppUrl(`holi-app://${HOST}/`)).toMatchObject({ bundle: BUNDLE, rel: 'index.html' })
    expect(parseAppUrl(`holi-app://${HOST}`)).toMatchObject({ bundle: BUNDLE, rel: 'index.html' })
  })

  it('decodes the path', () => {
    expect(parseAppUrl(`holi-app://${HOST}/a%20b.css`)).toMatchObject({ rel: 'a b.css' })
  })

  it('reads a host that arrives upper-cased the same', () => {
    expect(parseAppUrl(`holi-app://${HOST.toUpperCase()}/index.html`)).toMatchObject({
      bundle: BUNDLE,
    })
  })

  it('is null for a host that is not a bundle', () => {
    expect(parseAppUrl('holi-app://retro/index.html')).toBeNull()
    expect(parseAppUrl(`holi-app://${appHost('.claude/x.app')}/index.html`)).toBeNull()
  })

  it('is null for another scheme or for a non-URL', () => {
    expect(parseAppUrl(`holi-vault://${HOST}/x`)).toBeNull()
    expect(parseAppUrl('not a url')).toBeNull()
  })
})

describe('appFileAbsPath', () => {
  it('resolves inside ONE bundle', () => {
    expect(appFileAbsPath(ROOT, BUNDLE, 'index.html')).toBe(`${APP}${sep}index.html`)
    expect(appFileAbsPath(ROOT, BUNDLE, 'sub/a.js')).toBe(`${APP}${sep}sub${sep}a.js`)
  })

  it('refuses to leave that bundle', () => {
    expect(appFileAbsPath(ROOT, BUNDLE, '../../../etc/passwd')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, '../Other.app/index.html')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, '/abs')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, '')).toBeNull()
  })

  it('never serves the store: records are reached through the bridge only', () => {
    expect(appFileAbsPath(ROOT, BUNDLE, 'data/items/a.json')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, 'data')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, './data/a.json')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, 'Data/items/a.json')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, 'DATA/items/a.json')).toBeNull()
    expect(appFileAbsPath(ROOT, BUNDLE, 'database.js')).toBe(`${APP}${sep}database.js`)
    expect(appFileAbsPath(ROOT, BUNDLE, 'lib/data/x.js')).toBe(
      `${APP}${sep}lib${sep}data${sep}x.js`,
    )
  })

  it('refuses a path that is not a bundle even when the file path is fine', () => {
    expect(appFileAbsPath(ROOT, '../x.app', 'index.html')).toBeNull()
    expect(appFileAbsPath(ROOT, 'notes', 'index.html')).toBeNull()
    expect(appFileAbsPath(ROOT, '.claude/x.app', 'index.html')).toBeNull()
  })

  it('always lands under the one bundle — the containment guarantee', () => {
    for (const rel of ['index.html', 'sub/a.js', './index.html', 'sub//deep/a.js']) {
      const out = appFileAbsPath(ROOT, BUNDLE, rel)
      expect(out).not.toBeNull()
      expect(out!.startsWith(`${APP}${sep}`)).toBe(true)
    }
  })
})

describe('injectAppHead', () => {
  const HEAD = '<!--injected-->'

  it('puts the block immediately after the opening head tag', () => {
    const out = injectAppHead('<html><head><title>x</title></head>', HEAD)
    expect(out).toBe(`<html><head>${HEAD}<title>x</title></head>`)
  })

  it('matches a head tag carrying attributes', () => {
    const out = injectAppHead('<html><head lang="en"><title>x</title></head>', HEAD)
    expect(out).toBe(`<html><head lang="en">${HEAD}<title>x</title></head>`)
  })

  it('prepends when the document has no head — an app may ship a bare fragment', () => {
    expect(injectAppHead('<h1>hi</h1>', HEAD)).toBe(`${HEAD}<h1>hi</h1>`)
  })

  it('changes nothing else about the document', () => {
    const src = '<html><head><title>x</title></head><body><p>a &amp; b</p></body></html>'
    expect(injectAppHead(src, HEAD).replace(HEAD, '')).toBe(src)
  })
})

describe('appHeadHtml', () => {
  it('gives an UNTHEMED vault the full required palette without contextual overrides', () => {
    const requiredTokens = THEME_TOKENS.filter((token) => token !== 'selected-tab')
    for (const mode of ['light', 'dark'] as const) {
      expect(missingBaseTokens(mode), mode).toEqual(['selected-tab'])
      const out = appHeadHtml({}, mode)
      for (const token of requiredTokens) {
        expect(out, `${mode} ${token}`).toContain(`--${token}:`)
      }
      expect(out).not.toContain('--selected-tab:')
    }
  })

  it('preserves an explicit contextual selected-tab override', () => {
    const out = appHeadHtml({ 'selected-tab': 'oklch(0.7 0.1 250)' }, 'dark')
    expect(out).toContain('--selected-tab:oklch(0.7 0.1 250)')
  })

  it('declares every colour the palette refers to', () => {
    for (const mode of ['light', 'dark'] as const) {
      const out = appHeadHtml({ primary: 'var(--color-violet-500)' }, mode)
      const declared = new Set([...out.matchAll(/[{;](--[a-z0-9-]+):/g)].map((m) => m[1]))
      for (const [, name] of out.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
        expect(declared, `${mode} ${name}`).toContain(name)
      }
    }
  })

  it('lets the vault override a base token', () => {
    const out = appHeadHtml({ primary: 'oklch(0.7 0.1 250)' }, 'dark')
    expect(out.indexOf('--primary:oklch(0.7 0.1 250)')).toBeGreaterThan(
      out.indexOf(`--primary:${appBaseTokens('dark')['primary']}`),
    )
  })

  it('writes the resolved theme onto :root as custom properties', () => {
    const out = appHeadHtml({ primary: 'oklch(0.7 0.1 250)' }, 'dark')
    expect(out).toMatch(/<style>:root\{[^<]*--primary:oklch\(0\.7 0\.1 250\)[^<]*\}<\/style>/)
  })

  it('carries the bridge shim in a script tag', () => {
    expect(appHeadHtml({}, 'dark')).toContain(`<script>${BRIDGE_JS}</script>`)
    expect(appHeadHtml({}, 'dark')).toContain(`<script>${APP_HINTS_JS}</script>`)
  })

  it('cannot be escaped by a hostile token value', () => {
    const out = appHeadHtml({ primary: '</style><script>alert(1)</script>' }, 'dark')
    expect(out).not.toContain('alert(1)</script>')
    expect(out.match(/<style>/g)).toHaveLength(1)
    expect(out.match(/<\/style>/g)).toHaveLength(1)
    expect(out.match(/<script>/g)).toHaveLength(2)
    expect(out.match(/<\/script>/g)).toHaveLength(2)
  })
})

describe('BRIDGE_JS', () => {
  it('places the document nonce before the bridge and requires it in messages', () => {
    const html = appHeadHtml({}, 'dark', 'document-nonce')
    expect(html.indexOf('document-nonce')).toBeLessThan(
      html.indexOf(`<script>${BRIDGE_JS}</script>`),
    )
    expect(BRIDGE_JS).toContain('msg.nonce !== nonce')
    expect(BRIDGE_JS).toContain('{ nonce, log:')
  })

  it('waits for the delayed external command script before announcing ready', async () => {
    const nonce = 'document-nonce'
    const events = new Map<string, ((event?: unknown) => void)[]>()
    const messages: unknown[] = []
    const parent = { postMessage: (message: unknown) => messages.push(message) }
    const window: Record<string, unknown> = {}
    const document = {
      readyState: 'loading',
      querySelector: () => ({ content: nonce }),
    }
    const fake = {
      addEventListener: (type: string, listener: (event?: unknown) => void) => {
        const listeners = events.get(type) ?? []
        listeners.push(listener)
        events.set(type, listeners)
      },
      parent,
      document,
      window,
      crypto: { randomUUID: () => 'request' },
      setInterval: () => 0,
      console: { error: () => {}, warn: () => {}, info: () => {}, log: () => {} },
      HTMLElement: class {},
      CSSStyleSheet: class {
        replaceSync() {}
      },
      customElements: { get: () => undefined, define: () => {} },
    }
    const execute = (script: string) =>
      new Function(...Object.keys(fake), script)(...Object.values(fake))

    execute(BRIDGE_JS)
    execute(COMMAND_JS)
    expect(messages).toEqual([])

    ;(window.holi as { command: (fn: (input: { text: string }) => unknown) => void }).command(
      (input) => ({ received: input.text }),
    )
    for (const listener of events.get('DOMContentLoaded') ?? []) listener()
    expect(messages).toEqual([{ nonce, ready: true }])

    for (const listener of events.get('message') ?? []) {
      void listener({
        source: parent,
        data: { nonce, run: { text: 'delayed-input' } },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(messages.at(-1)).toEqual({
      nonce,
      command: { ok: true, value: { received: 'delayed-input' } },
    })
  })

  it('implements every method on the wire', () => {
    for (const method of APP_METHODS) {
      expect(BRIDGE_JS).toContain(`'${method}'`)
    }
  })

  it('parses: a syntax slip in the string is an app that silently does nothing', () => {
    expect(() => new Function(BRIDGE_JS)).not.toThrow()
  })

  it('defines <holi-note> and holi.on', () => {
    expect(BRIDGE_JS).toContain("customElements.define('holi-note'")
    expect(BRIDGE_JS).toContain('    on,')
  })

  it('routes a push to its listeners and a reply to its caller', () => {
    const handlers: ((e: { source: unknown; data: unknown }) => void)[] = []
    const sent: { id: string; method: string; nonce: string }[] = []
    const nonce = 'document-nonce'
    const parent = {
      postMessage: (m: { id: string; method: string; nonce: string }) => sent.push(m),
    }
    const win: Record<string, unknown> = {}
    const fake = {
      addEventListener: (_: string, fn: (e: { source: unknown; data: unknown }) => void) =>
        handlers.push(fn),
      parent,
      document: { querySelector: () => ({ content: nonce }) },
      window: win,
      crypto: { randomUUID: () => `id${sent.length}` },
      console: { error: () => {}, warn: () => {}, info: () => {}, log: () => {} },
      HTMLElement: class {},
      customElements: { get: () => undefined, define: () => {} },
    }
    new Function(...Object.keys(fake), BRIDGE_JS)(...Object.values(fake))
    const holi = win.holi as {
      on(t: string, fn: () => void): () => void
      sync: { status(): Promise<unknown> }
    }
    const heard: string[] = []
    const off = holi.on('docs', () => heard.push('docs'))
    const deliver = (data: unknown) =>
      handlers.forEach((h) => h({ source: parent, data: { nonce, ...(data as object) } }))

    deliver({ push: 'docs' })
    off()
    deliver({ push: 'docs' })
    expect(heard).toEqual(['docs'])

    const status = holi.sync.status()
    expect(sent.at(-1)).toMatchObject({ method: 'sync.status', nonce })
    deliver({ id: sent.at(-1)!.id, ok: true, value: { kind: 'up-to-date' } })
    return expect(status).resolves.toEqual({ kind: 'up-to-date' })
  })

  it('does not reach for anything the frame cannot have', () => {
    expect(BRIDGE_JS).not.toContain('localStorage')
    expect(BRIDGE_JS).toContain("'*'")
  })
})

describe('servableAppFile', () => {
  it('serves a real file and refuses one reached through a symlink', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-app-proto-'))
    try {
      await mkdir(join(root, '.holi/memory'), { recursive: true })
      await writeFile(join(root, '.holi/memory/x.md'), 'secret')
      await mkdir(join(root, BUNDLE), { recursive: true })
      await writeFile(join(root, BUNDLE, 'index.html'), '<p></p>')
      await symlink('../../.holi/memory/x.md', join(root, BUNDLE, 'x.txt'))
      await symlink('../../.holi/memory', join(root, BUNDLE, 'lib'))
      expect(await servableAppFile(root, BUNDLE, 'index.html')).not.toBeNull()
      expect(await servableAppFile(root, BUNDLE, 'x.txt')).toBeNull()
      expect(await servableAppFile(root, BUNDLE, 'lib/x.md')).toBeNull()
      expect(await servableAppFile(root, BUNDLE, 'data/a.json')).toBeNull()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
