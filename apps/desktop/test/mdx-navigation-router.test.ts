import { mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveMarkdownHref, type MdxExecutionRef, type VaultSnapshot } from '@holi/shared'
import { describe, expect, it, vi } from 'vitest'
import { pollFixture, within } from './fixtures/fixture-deadline'
import { executionRig, gate, REMOTE } from './fixtures/mdx-router'

type App = Awaited<ReturnType<typeof executionRig>>

async function present(app: App, generation = 1, owner?: Awaited<ReturnType<App['acquire']>>) {
  const lease = owner ?? (await app.acquire())
  const result = await app.mdx.compileModules({ ...lease, generation, source: '# Preview' })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  const ref = { ...lease, ...result.artifact!, epoch: generation }
  await app.mdx.presentExecution({
    ...ref,
    revision: 1,
    bounds: { x: 0, y: 0, width: 400, height: 300 },
    theme: 'light',
  })
  await pollFixture(
    async () => ((await app.mdx.executionState(ref)).kind === 'ready' ? true : undefined),
    performance.now() + 3000,
    'published preview becomes ready',
    10,
  )
  const view = [...app.native.attached].find((view) => view.graph.id === ref.id)!
  expect(view).toBeDefined()
  return { ref, view, lease }
}

async function navigationApp() {
  const showPath = vi.fn()
  const openExternal = vi.fn(async (_url: string) => {})
  let paths = ['page.mdx', 'notes/target.md', 'notes/next.mdx']
  let block: { entered: ReturnType<typeof gate>; resume: ReturnType<typeof gate> } | undefined
  const app = await executionRig({
    showPath,
    openExternal,
    snapshot: () =>
      ({
        docs: paths
          .filter((path) => path.endsWith('.md') && path !== 'notes/space name.md')
          .map((path) => ({ path })),
        files: paths.filter((path) => path.endsWith('.mdx')).map((path) => ({ path })),
        claimed: {
          notes: {
            items: paths.includes('notes/space name.md') ? [{ path: 'notes/space name.md' }] : [],
            broken: [],
          },
        },
      }) as unknown as VaultSnapshot,
    trust: (store) => ({
      ...store,
      async status(owner) {
        const pending = block
        if (pending) {
          block = undefined
          pending.entered.resolve()
          await pending.resume.promise
        }
        return store.status(owner)
      },
    }),
  })
  await mkdir(join(app.root, 'notes'))
  await writeFile(join(app.root, 'notes/target.md'), '# Next steps')
  await writeFile(join(app.root, 'notes/next.mdx'), '# Next preview')
  return {
    ...app,
    showPath,
    openExternal,
    paths: (next: string[]) => {
      paths = next
    },
    blockValidation() {
      const pending = { entered: gate(), resume: gate() }
      block = pending
      return pending
    },
  }
}

async function hide(app: App, ref: MdxExecutionRef) {
  await app.mdx.presentExecution({ ...ref, revision: 2, bounds: null, theme: 'light' })
}

describe('published MDX navigation through the main router', () => {
  it('preserves ordinary markdown navigation to local and claimed notes and hash links from non-markdown sources', () => {
    const snapshot = {
      docs: [{ path: 'private.local.md' }],
      files: [{ path: 'source.mdx' }, { path: 'other.mdx' }],
      claimed: { tasks: { items: [{ path: 'task.example.md' }], broken: [] } },
    }
    expect(resolveMarkdownHref('private.local.md#intro', 'source.mdx', snapshot)).toEqual({
      path: 'private.local.md',
      heading: 'intro',
    })
    expect(resolveMarkdownHref('task.example.md', 'source.mdx', snapshot)).toEqual({
      path: 'task.example.md',
    })
    expect(resolveMarkdownHref('#intro', 'source.mdx', snapshot)).toEqual({
      path: 'source.mdx',
      heading: 'intro',
    })
    expect(resolveMarkdownHref('other.mdx', 'source.mdx', snapshot)).toBeNull()
  })
  it('dispatches markdown, MDX and external links and returns same-source headings without opening a tab', async () => {
    const app = await navigationApp()
    const { view } = await present(app)
    await expect(view.activateLink('#next%20steps')).resolves.toEqual(
      expect.objectContaining({ heading: 'next steps' }),
    )
    await expect(view.activateLink('page.mdx#intro')).resolves.toEqual(
      expect.objectContaining({ heading: 'intro' }),
    )
    expect(app.showPath).not.toHaveBeenCalled()
    await view.activateLink('notes/target.md#next-steps')
    await view.activateLink('notes/next.mdx#intro')
    expect(app.showPath.mock.calls).toEqual([
      [REMOTE, 'notes/target.md', { heading: 'next-steps' }],
      [REMOTE, 'notes/next.mdx', { heading: 'intro' }],
    ])
    for (const url of [
      'https://example.com/guide',
      'http://example.com/',
      'mailto:hello@example.com',
    ]) {
      await view.activateLink(url)
    }
    expect(app.openExternal.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/guide',
      'http://example.com/',
      'mailto:hello@example.com',
    ])
  })

  it('resolves against the source folder and preserves encoded names and plugin-claimed markdown', async () => {
    const app = await navigationApp()
    const owner = await app.acquire()
    await app.mdx.releaseDiagnosticsLease(owner)
    await writeFile(join(app.root, 'notes/source.mdx'), '# Source')
    await writeFile(join(app.root, 'notes/space name.md'), '# Heading')
    app.paths(['notes/source.mdx', 'notes/space name.md', 'notes/next.mdx'])
    const { context } = await app.mdx.status({ remote: REMOTE })
    const lease = await app.mdx.acquireDiagnosticsLease({
      remote: REMOTE,
      path: 'notes/source.mdx',
      context: context!,
    })
    const { view } = await present(app, 1, lease)
    await view.activateLink('./space%20name.md#some%20heading')
    await view.activateLink('../notes/next.mdx')
    expect(app.showPath.mock.calls).toEqual([
      [REMOTE, 'notes/space name.md', { heading: 'some heading' }],
      [REMOTE, 'notes/next.mdx', {}],
    ])
  })

  it('refuses protected, missing, malformed, aliased and cross-vault destinations without effects', async () => {
    const app = await navigationApp()
    const rejected = [
      '.holi/memory/fact.md',
      '.holi/state/out.md',
      '.git/config.md',
      '.claude/skill.md',
      'AGENTS.md',
      'secret.local.md',
      '.env.notes.md',
      'missing.md',
      'notes/folder.md',
      'notes/Target.md',
      'alias.md',
      'notes/target.md?query=1',
      '%ZZ.md',
      'notes/target.md#%ZZ',
      '../../outside.md',
      '../../notes/target.md',
      '%2e%2e/notes/target.md',
      'https://',
      '//example.com/a.md',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'holi://open?vault=other/repo&path=a.md',
      'data:text/plain,x',
      'notes%2Ftarget.md',
      'notes\\target.md',
    ]
    app.paths(['page.mdx', ...rejected, 'notes/target.md'])
    for (const path of [
      '.holi/memory/fact.md',
      '.holi/state/out.md',
      '.git/config.md',
      '.claude/skill.md',
      'AGENTS.md',
      'secret.local.md',
      '.env.notes.md',
    ]) {
      await mkdir(join(app.root, path, '..'), { recursive: true })
      await writeFile(join(app.root, path), '# Protected')
    }
    await mkdir(join(app.root, 'notes/folder.md'))
    await symlink(join(app.root, 'notes/target.md'), join(app.root, 'alias.md'))
    const { view } = await present(app)
    for (const href of rejected) await expect(view.activateLink(href)).resolves.toBeNull()
    expect(app.showPath).not.toHaveBeenCalled()
    expect(app.openExternal).not.toHaveBeenCalled()
  })

  const invalidations = {
    hide: async (app: App, ref: MdxExecutionRef) => hide(app, ref),
    revoke: async (app: App) => {
      const { context } = await app.mdx.status({ remote: REMOTE })
      await app.mdx.revoke({ remote: REMOTE, context: context! })
    },
    replacement: async (
      app: App,
      _ref: MdxExecutionRef,
      lease: Awaited<ReturnType<App['acquire']>>,
    ) => {
      await present(app, 2, lease)
    },
    revision: async (app: App, ref: MdxExecutionRef) => {
      await app.mdx.presentExecution({
        ...ref,
        revision: 2,
        bounds: { x: 10, y: 0, width: 400, height: 300 },
        theme: 'dark',
      })
    },
    epoch: async (app: App, ref: MdxExecutionRef) => {
      await hide(app, ref)
      const next = { ...ref, epoch: ref.epoch + 1 }
      await app.mdx.presentExecution({
        ...next,
        revision: 1,
        bounds: { x: 0, y: 0, width: 400, height: 300 },
        theme: 'light',
      })
      await pollFixture(
        async () => ((await app.mdx.executionState(next)).kind === 'ready' ? true : undefined),
        performance.now() + 3000,
        'replacement epoch becomes ready',
        10,
      )
    },
    root: async (app: App) => {
      await rename(app.root, `${app.root}-retired`)
      await mkdir(app.root)
      await writeFile(join(app.root, 'page.mdx'), '# Replacement source')
    },
    document: async (app: App) => {
      app.retireDocument()
    },
    account: async (app: App) => {
      await app.caller.auth.signOut()
    },
    vault: async (app: App) => {
      const remote = 'syv-ai/other'
      await app.registry.add({ remote, path: app.root, name: 'other', lastOpenedAt: '2026-01-01' })
      await app.caller.vaults.open({ remote })
    },
  }
  it('expires a returned heading capability on revision supersession without retiring the preview', async () => {
    const app = await navigationApp()
    const { ref, view } = await present(app)
    const heading = await view.activateLink('#intro')
    expect(heading?.current()).toBe(true)
    await invalidations.revision(app, ref)
    expect(heading?.current()).toBe(false)
    expect((await app.mdx.executionState(ref)).kind).toBe('ready')
    const next = await view.activateLink('#intro')
    expect(next?.current()).toBe(true)
  })

  for (const href of ['notes/target.md#intro', 'https://example.com/', '#intro']) {
    it.each(Object.entries(invalidations))(
      `suppresses ${href} when %s occurs during awaited validation`,
      async (_name, invalidate) => {
        const app = await navigationApp()
        const { ref, view, lease } = await present(app)
        const pending = app.blockValidation()
        const navigation = view.activateLink(href)
        await within(pending.entered.promise, 3000, 'navigation awaits validation')
        try {
          await invalidate(app, ref, lease)
        } finally {
          pending.resume.resolve()
        }
        await expect(navigation).resolves.toBeNull()
        expect(app.showPath).not.toHaveBeenCalled()
        expect(app.openExternal).not.toHaveBeenCalled()
      },
    )
  }

  it('keeps an independent live presentation usable when another is hidden', async () => {
    const app = await navigationApp()
    const first = await present(app)
    const second = await present(app)
    const pending = app.blockValidation()
    const navigation = first.view.activateLink('notes/next.mdx#intro')
    await within(pending.entered.promise, 3000, 'navigation awaits validation')
    await hide(app, second.ref)
    pending.resume.resolve()
    await expect(navigation).resolves.toBeNull()
    await expect(second.view.activateLink('notes/target.md')).resolves.toBeNull()
    expect(app.showPath.mock.calls).toEqual([[REMOTE, 'notes/next.mdx', { heading: 'intro' }]])
  })
})
