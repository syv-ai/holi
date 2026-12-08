import { mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'acorn'
import { MAX_MDX_ARTIFACT_BYTES } from '@holi/shared'
import { expect, it } from 'vitest'
import { gate, REMOTE, resourceRig } from './fixtures/mdx-router'

type Rig = Awaited<ReturnType<typeof resourceRig>>

async function publish(rig: Rig, source = '# Artifact', generation = 1, owner?: { lease: string }) {
  const lease = owner ?? (await rig.acquire())
  const result = await rig.mdx.compileModules({ ...lease, generation, source })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  expect(result.artifact!.generation).toBe(generation)
  return { ...lease, ...result.artifact! }
}

it('returns a complete inert browser ESM graph with local and host-runtime import targets', async () => {
  const rig = await resourceRig()
  await writeFile(join(rig.root, 'labels.js'), "export const label = 'ready'\n")
  await writeFile(join(rig.root, 'index.js'), "export { label } from './labels.js'\n")
  await writeFile(
    join(rig.root, 'card.jsx'),
    [
      "import React from 'react'",
      "import { label } from './index.js'",
      'export const Card = ({children}) => <React.Fragment><section aria-label={label}>{children}</section></React.Fragment>',
    ].join('\n'),
  )
  await writeFile(join(rig.root, 'child.mdx'), '# Nested MDX\n\n{1 + 2}\n')
  const source = [
    "import { Card } from './card.jsx'",
    "import Child from './child.mdx'",
    "export { label } from './index.js'",
    'export const probe = (() => { globalThis.__holi_artifact_source_executed__ = true; return 1 })()',
    '',
    '# Subject',
    '',
    '<Card><Child /></Card>',
  ].join('\n')
  expect(globalThis).not.toHaveProperty('__holi_artifact_source_executed__')
  const published = await publish(rig, source)
  const graph = await rig.mdx.acquireArtifact(published)
  expect(graph).toMatchObject({ id: published.id, generation: 1, entry: 'page.mdx' })
  expect(graph.modules.map(({ path }) => path).sort()).toEqual([
    'card.jsx',
    'child.mdx',
    'index.js',
    'labels.js',
    'page.mdx',
  ])
  for (const module of graph.modules)
    expect(() => parse(module.code, { sourceType: 'module', ecmaVersion: 'latest' })).not.toThrow()
  expect(graph.modules.find(({ path }) => path === 'page.mdx')!.imports).toMatchObject({
    './card.jsx': { path: 'card.jsx' },
    './child.mdx': { path: 'child.mdx' },
    'react/jsx-runtime': { runtime: 'react/jsx-runtime' },
  })
  expect(graph.modules.find(({ path }) => path === 'card.jsx')!.imports).toMatchObject({
    './index.js': { path: 'index.js' },
    react: { runtime: 'react' },
    'react/jsx-runtime': { runtime: 'react/jsx-runtime' },
  })
  expect(globalThis).not.toHaveProperty('__holi_artifact_source_executed__')
  graph.modules.length = 0
  expect((await rig.mdx.acquireArtifact(published)).modules).toHaveLength(5)
  expect(
    await rig.mdx.compile({ ...published, generation: 2, source: '# Diagnostics only' }),
  ).toEqual([])
  const ordinary = await rig.mdx.compile({
    ...published,
    generation: 3,
    source:
      "import { Fragment } from 'react'\nimport { jsx } from 'react/jsx-runtime'\n\n{jsx(Fragment, { children: 'Ready' })}",
  })
  expect(ordinary).toEqual([])
  await expect(rig.mdx.acquireArtifact(published)).rejects.toThrow()
})

it('publishes a complete graph with redirect and transitive external module identities', async () => {
  const rig = await resourceRig()
  const owner = await rig.acquire()
  const root = 'https://one.example/root.js?entry=one'
  const redirected = 'https://two.example/root.js?entry=one'
  const child = 'https://three.example/child.js?variant=a'
  const childOther = 'https://three.example/child.js?variant=b'
  const source = `import { value } from '${root}'\nexport { value }\n`
  rig.routes.set(root, { redirect: redirected })
  rig.routes.set(redirected, {
    text: `import { child } from '${child}'\nimport { child as other } from '${childOther}'\nexport const value = child + other`,
  })
  rig.routes.set(child, { text: 'export const child = 20' })
  rig.routes.set(childOther, { text: 'export const child = 22' })
  await rig.mdx.compile({ ...owner, generation: 1, source })
  expect(rig.contacts).toEqual([])
  for (let count = 0; count < 3; count++) {
    const pending = (await rig.mdx.externalResources(owner)).pending
    expect(pending.length).toBeGreaterThan(0)
    await rig.mdx.approveExternalResource({ ...owner, requestId: pending[0]!.id })
    const result = await rig.mdx.compileModules({ ...owner, generation: count + 2, source })
    if (count < 2) expect(result.artifact).toBeUndefined()
  }
  const result = await rig.mdx.compileModules({ ...owner, generation: 5, source })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  const graph = await rig.mdx.acquireArtifact({ ...owner, ...result.artifact! })
  expect(graph.modules.map(({ path }) => path).sort()).toEqual(
    [redirected, child, childOther, 'page.mdx'].sort(),
  )
  expect(graph.modules.find(({ path }) => path === 'page.mdx')!.imports[root]).toEqual({
    path: redirected,
  })
  const redirectedModule = graph.modules.find(({ path }) => path === redirected)!
  expect(redirectedModule.imports[child]).toEqual({ path: child })
  expect(redirectedModule.imports[childOther]).toEqual({ path: childOther })
})

it('supports bundled React imports in Source and Preview for approved external ESM', async () => {
  const rig = await resourceRig()
  const owner = await rig.acquire()
  const url = 'https://one.example/module.js?variant=one'
  const source = `import { value } from '${url}'\nexport { value }\n`
  rig.routes.set(url, {
    text: [
      "import { Fragment } from 'react'",
      "import { jsx } from 'react/jsx-runtime'",
      "export const value = jsx(Fragment, { children: 'Ready' })",
    ].join('\n'),
  })
  await rig.mdx.compile({ ...owner, generation: 1, source })
  const pending = (await rig.mdx.externalResources(owner)).pending
  expect(pending).toHaveLength(1)
  expect(rig.contacts).toEqual([])
  await rig.mdx.approveExternalResource({ ...owner, requestId: pending[0]!.id })
  const result = await rig.mdx.compileModules({ ...owner, generation: 2, source })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  const graph = await rig.mdx.acquireArtifact({ ...owner, ...result.artifact! })
  expect(graph.modules.map(({ path }) => path).sort()).toEqual([
    'https://one.example/module.js?variant=one',
    'page.mdx',
  ])
  expect(graph.modules.find(({ path }) => path === 'page.mdx')!.imports[url]).toEqual({
    path: url,
  })
  expect(graph.modules.find(({ path }) => path === url)!.imports).toEqual({
    react: { runtime: 'react' },
    'react/jsx-runtime': { runtime: 'react/jsx-runtime' },
  })
  await expect(rig.mdx.compile({ ...owner, generation: 3, source })).resolves.toEqual([])
  expect(new Set(rig.contacts)).toEqual(new Set([url]))
  expect((await rig.mdx.externalResources(owner)).pending).toEqual([])
})

it.each([
  'missing',
  'unsupported',
  'node built-in',
  'unbundled react subpath',
  'dynamic import',
  'commonjs',
  'protected',
  'symlink',
  'cycle',
  'module limit',
  'depth limit',
  'aggregate source limit',
  'emitted code limit',
  'private syntax error',
])('publishes no partial graph for %s', async (kind) => {
  const rig = await resourceRig()
  const marker = 'PRIVATE_ARTIFACT_INPUT_MUST_NOT_APPEAR_IN_DIAGNOSTICS'
  let source = "import './missing.js'\n"
  if (kind === 'unsupported') source = "import './data.json'\n"
  if (kind === 'node built-in') source = "import 'node:fs'\n"
  if (kind === 'unbundled react subpath') source = "import 'react/jsx-dev-runtime'\n"
  if (kind === 'dynamic import') source = "{import('./part.js')}\n"
  if (kind === 'commonjs') source = "{require('./part.js')}\n"
  if (kind === 'protected') {
    await mkdir(join(rig.root, '.holi', 'state'), { recursive: true })
    await writeFile(
      join(rig.root, '.holi', 'state', 'private.js'),
      `export const secret = '${marker}'`,
    )
    source = "import './.HOLI/state/private.js'\n"
  }
  if (kind === 'symlink') {
    await writeFile(join(rig.root, 'private.local.js'), `export const secret = '${marker}'`)
    await symlink(join(rig.root, 'private.local.js'), join(rig.root, 'part.js'))
    source = "import './part.js'\n"
  }
  if (kind === 'cycle') {
    await writeFile(join(rig.root, 'a.js'), "export * from './b.js'")
    await writeFile(join(rig.root, 'b.js'), "export * from './a.js'")
    source = "import './a.js'\n"
  }
  if (
    kind === 'module limit' ||
    kind === 'aggregate source limit' ||
    kind === 'emitted code limit'
  ) {
    const count = kind === 'module limit' ? 64 : kind === 'aggregate source limit' ? 6 : 4
    const body =
      kind === 'aggregate source limit'
        ? `/*${' '.repeat(200 * 1024)}*/\nexport const x = 1`
        : kind === 'emitted code limit'
          ? `export default () => <>${'\u0001'.repeat(100 * 1024)}</>`
          : 'export const x = 1'
    const extension = kind === 'emitted code limit' ? 'jsx' : 'js'
    for (let index = 0; index < count; index++)
      await writeFile(join(rig.root, `part${index}.${extension}`), body)
    source =
      Array.from({ length: count }, (_, index) => `import './part${index}.${extension}'`).join(
        '\n',
      ) + '\n'
  }
  if (kind === 'depth limit') {
    for (let index = 0; index < 18; index++)
      await writeFile(
        join(rig.root, `part${index}.js`),
        index === 17 ? 'export const x = 1' : `export * from './part${index + 1}.js'`,
      )
    source = "import './part0.js'\n"
  }
  if (kind === 'private syntax error') {
    await writeFile(join(rig.root, 'part.js'), `export const secret = /${marker}[z-a]/`)
    source = "import './part.js'\n"
  }
  const owner = await rig.acquire()
  if (kind === 'emitted code limit') {
    const single = await rig.mdx.compileModules({
      ...owner,
      generation: 1,
      source: "import './part0.jsx'\n",
    })
    expect(single.diagnostics).toEqual([])
    expect(single.artifact).toBeDefined()
    const graph = await rig.mdx.acquireArtifact({ ...owner, ...single.artifact! })
    const emittedBytes = graph.modules.reduce(
      (total, module) => total + new TextEncoder().encode(module.code).byteLength,
      0,
    )
    expect(emittedBytes).toBeLessThan(MAX_MDX_ARTIFACT_BYTES)
    expect(emittedBytes * 4).toBeGreaterThan(MAX_MDX_ARTIFACT_BYTES)
  }
  const result = await rig.mdx.compileModules({ ...owner, generation: 1, source })
  expect(result.diagnostics.length).toBeGreaterThan(0)
  expect(result.artifact).toBeUndefined()
  expect(JSON.stringify(result)).not.toContain(marker)
})

it.each(['malformed stylesheet', 'unsupported media', 'private image', 'direct binary import'])(
  'refuses a publication containing %s',
  async (kind) => {
    const rig = await resourceRig()
    await writeFile(join(rig.root, 'photo.png'), Buffer.from([0x89, 0x50, 0xff]))
    await writeFile(join(rig.root, 'photo.local.png'), Buffer.from([0x89, 0x50, 0xff]))
    await writeFile(join(rig.root, 'clip.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    const css =
      kind === 'malformed stylesheet'
        ? 'body { background: url(./photo.png)'
        : kind === 'unsupported media'
          ? 'body { background: url(./clip.webm) }'
          : 'body { background: url(./photo.local.png) }'
    await writeFile(join(rig.root, 'style.css'), css)
    const owner = await rig.acquire()
    const source = kind === 'direct binary import' ? "import './photo.png'" : "import './style.css'"
    const result = await rig.mdx.compileModules({ ...owner, generation: 1, source })
    expect(result.diagnostics.length).toBeGreaterThan(0)
    expect(result.artifact).toBeUndefined()
  },
)

it('shares the emitted payload budget between modules and stylesheet resources', async () => {
  const rig = await resourceRig()
  const body = `export default () => <>${'\u0001'.repeat(100 * 1024)}</>`
  for (const letter of ['a', 'b', 'c']) await writeFile(join(rig.root, `${letter}.jsx`), body)
  const binary = Buffer.alloc(160 * 1024, 0xff)
  await writeFile(join(rig.root, 'photo.png'), binary)
  await writeFile(join(rig.root, 'body.woff2'), binary)
  await writeFile(join(rig.root, 'style.css'), 'body { background: url(./photo.png) }')
  const source = "import './a.jsx'\nimport './b.jsx'\nimport './c.jsx'\nimport './style.css'"
  const published = await publish(rig, source)
  expect((await rig.mdx.acquireArtifact(published)).resources).toHaveLength(2)
  await writeFile(
    join(rig.root, 'style.css'),
    'body { background: url(./photo.png) }\n@font-face { font-family: body; src: url(./body.woff2) }',
  )
  const oversized = await rig.mdx.compileModules({ ...published, generation: 2, source })
  expect(oversized.diagnostics.length).toBeGreaterThan(0)
  expect(oversized.artifact).toBeUndefined()
})

it('includes expanded stylesheet mappings in the transport budget', async () => {
  const rig = await resourceRig()
  const origin = 'https://one.example'
  const directory = `${origin}/${'a'.repeat(3500)}`
  const source = Array.from({ length: 20 }, (_, index) => {
    const url = `${origin}/${index}.css`
    const final = `${directory}/${index}.css`
    rig.routes.set(url, { redirect: final })
    rig.routes.set(final, {
      text: Array.from({ length: 64 }, (_, edge) => `@import "nested.css#${edge}";`).join('\n'),
    })
    return `import '${url}'`
  }).join('\n')
  rig.routes.set(`${directory}/nested.css`, { text: 'body {}' })
  const owner = await rig.acquire()
  const single = source.split('\n')[0]!
  await rig.mdx.compileModules({ ...owner, generation: 1, source: single })
  const { pending } = await rig.mdx.externalResources(owner)
  expect(pending).toMatchObject([{ origin }])
  await rig.mdx.approveExternalResource({ ...owner, requestId: pending[0]!.id })
  const published = await publish(rig, single, 2, owner)
  expect((await rig.mdx.acquireArtifact(published)).resources).toHaveLength(2)
  const oversized = await rig.mdx.compileModules({ ...owner, generation: 3, source })
  expect(oversized.diagnostics.length).toBeGreaterThan(0)
  expect(oversized.artifact).toBeUndefined()
})

it.each(['style.css', 'photo.png'])(
  'retires the diagnostics lease after a public write to %s',
  async (path) => {
    const rig = await resourceRig()
    const css = 'body { background: url(./photo.png) }'
    const image = Buffer.from([0x89, 0x50, 0xff])
    await writeFile(join(rig.root, 'part.js'), "import './style.css'")
    await writeFile(join(rig.root, 'style.css'), css)
    await writeFile(join(rig.root, 'photo.png'), image)
    const published = await publish(rig, "import './part.js'")
    const graph = await rig.mdx.acquireArtifact(published)
    expect(graph.modules.find((module) => module.path === 'part.js')?.imports).toEqual({
      './style.css': { path: 'style.css' },
    })
    expect(graph.resources).toHaveLength(2)
    expect(graph.resources).toEqual(
      expect.arrayContaining([
        {
          kind: 'stylesheet',
          path: 'style.css',
          source: css,
          imports: { './photo.png': { path: 'photo.png' } },
        },
        { kind: 'binary', path: 'photo.png', mime: 'image/png', base64: image.toString('base64') },
      ]),
    )
    await rig.caller.files.write({
      remote: REMOTE,
      path,
      bytes: path === 'style.css' ? Buffer.from('body {}') : image,
    })
    await expect(rig.mdx.externalResources(published)).rejects.toThrow()
    await expect(rig.mdx.acquireArtifact(published)).rejects.toThrow()
  },
)

it('rejects forged ownership, generation, IDs, and oversized UTF-8 input', async () => {
  const rig = await resourceRig()
  const published = await publish(rig)
  const other = await rig.acquire()
  for (const request of [
    { ...published, ...other },
    { ...published, generation: 2 },
    { ...published, id: '0'.repeat(64) },
    { ...published, id: '../other' },
    { ...published, generation: -1 },
  ])
    await expect(rig.mdx.acquireArtifact(request)).rejects.toThrow()
  await expect(
    rig.mdx.compileModules({ ...published, generation: 2, source: '🪿'.repeat(70000) }),
  ).rejects.toThrow()
})

it.each([
  'same generation',
  'new generation',
  'failed replacement',
  'cancel',
  'release',
  'trust',
  'account',
  'document',
  'vault',
])('retires publication after %s changes', async (change) => {
  const rig = await resourceRig()
  const published = await publish(rig)
  if (change === 'same generation' || change === 'new generation')
    await publish(rig, '# Replacement', change === 'same generation' ? 1 : 2, published)
  if (change === 'failed replacement') {
    const result = await rig.mdx.compileModules({
      ...published,
      generation: 2,
      source: "import './missing.js'\n",
    })
    expect(result.artifact).toBeUndefined()
  }
  if (change === 'cancel') await rig.mdx.cancelCompile({ ...published, generation: 1 })
  if (change === 'release') await rig.mdx.releaseDiagnosticsLease(published)
  if (change === 'trust') {
    const status = await rig.mdx.status({ remote: REMOTE })
    await rig.mdx.revoke({ remote: REMOTE, context: status.context! })
  }
  if (change === 'account') await rig.session.signOut()
  if (change === 'document') rig.retireDocument()
  if (change === 'vault') {
    await rig.registry.add({
      remote: 'syv-ai/other',
      path: rig.root,
      name: 'other',
      lastOpenedAt: '2026-01-01',
    })
    await rig.caller.vaults.open({ remote: 'syv-ai/other' })
    await rig.caller.vaults.open({ remote: REMOTE })
  }
  await expect(rig.mdx.acquireArtifact(published)).rejects.toThrow()
})

it('retires an externally-backed publication immediately after consent is revoked', async () => {
  const rig = await resourceRig()
  const owner = await rig.acquire()
  const url = 'https://one.example/module.js?variant=one'
  const source = `import { value } from '${url}'\nexport { value }\n`
  rig.routes.set(url, { text: 'export const value = 1' })
  await rig.mdx.compile({ ...owner, generation: 1, source })
  const pending = (await rig.mdx.externalResources(owner)).pending
  await rig.mdx.approveExternalResource({ ...owner, requestId: pending[0]!.id })
  const result = await rig.mdx.compileModules({ ...owner, generation: 2, source })
  expect(result.artifact).toBeDefined()
  const published = { ...owner, ...result.artifact! }
  expect(await rig.mdx.acquireArtifact(published)).toBeDefined()
  const approval = (await rig.mdx.externalResources(owner)).approved[0]!
  await rig.mdx.revokeExternalResource({ ...owner, grantId: approval.id })
  await expect(rig.mdx.acquireArtifact(published)).rejects.toThrow()
})

it.each(['content', 'symlink replacement', 'public path write'])(
  'refuses acquisition after dependency %s',
  async (change) => {
    const rig = await resourceRig()
    const path = join(rig.root, 'part.js')
    await writeFile(path, 'export const value = 1')
    const published = await publish(rig, "import './part.js'\n")
    if (change === 'content') await writeFile(path, 'export const value = 200')
    if (change === 'symlink replacement') {
      await rename(path, join(rig.root, 'moved.js'))
      await symlink(join(rig.root, 'moved.js'), path)
    }
    if (change === 'public path write')
      await rig.caller.files.write({
        remote: REMOTE,
        path: 'part.js',
        bytes: new TextEncoder().encode('export const value = 2'),
      })
    await expect(rig.mdx.acquireArtifact(published)).rejects.toThrow()
  },
)

it('does not publish superseded in-flight work even when a generation number is reused', async () => {
  const entered = gate()
  const resume = gate()
  let first = true
  const rig = await resourceRig(false, {
    holdInspection: async (signal) => {
      if (!first) return
      first = false
      entered.resolve()
      await resume.promise
      signal.throwIfAborted()
    },
  })
  const owner = await rig.acquire()
  const pending = rig.mdx.compileModules({ ...owner, generation: 1, source: '# Superseded' })
  const rejected = expect(pending).rejects.toThrow()
  try {
    await entered.promise
    const current = await publish(rig, '# Current', 1, owner)
    resume.resolve()
    await rejected
    expect(await rig.mdx.acquireArtifact(current)).toMatchObject({ id: current.id, generation: 1 })
  } finally {
    resume.resolve()
  }
})

it('preserves diagnostics-only inspection while an unrelated path is saved', async () => {
  const entered = gate()
  const resume = gate()
  const rig = await resourceRig(false, {
    holdInspection: async (signal) => {
      entered.resolve()
      await resume.promise
      signal.throwIfAborted()
    },
  })
  const owner = await rig.acquire()
  const pending = rig.mdx.compile({ ...owner, generation: 1, source: '# Unchanged source' })
  const completed = expect(pending).resolves.toEqual([])
  try {
    await entered.promise
    await rig.caller.files.write({
      remote: REMOTE,
      path: 'unrelated.js',
      bytes: new TextEncoder().encode('export const x = 1'),
    })
  } finally {
    resume.resolve()
  }
  await completed
})
