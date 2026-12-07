import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { REMOTE, resourceRig } from './fixtures/mdx-router'

test('relative MDX, JSX and JS imports follow a folder but not an isolated file move', async () => {
  const app = await resourceRig()
  const source = [
    "import Child from './parts/child.mdx'",
    "import { Card } from './parts/card.jsx'",
    "import { label } from './parts/label.js'",
    '',
    '# Héllo 🌱 {label}',
    '',
    '<Card><Child /></Card>',
    '',
  ].join('\r\n')
  const files = {
    'page.mdx': source,
    'parts/child.mdx': "import { label } from './label.js'\n\n## Child {label}\n",
    'parts/card.jsx':
      "import { label } from './label.js'\nexport const Card = ({ children }) => <section aria-label={label}>{children}</section>\n",
    'parts/label.js': "export const label = 'local café'\n",
  }
  await mkdir(join(app.root, 'notes/bundle/parts'), { recursive: true })
  for (const [path, text] of Object.entries(files))
    await writeFile(join(app.root, 'notes/bundle', path), text)

  const acquire = async (path: string) => {
    const { context } = await app.mdx.status({ remote: REMOTE })
    return app.mdx.acquireDiagnosticsLease({ remote: REMOTE, path, context: context! })
  }
  const healthy = async (path: string, text: string, directory: string, prefix = './parts/') => {
    const owner = await acquire(path)
    const result = await app.mdx.compileModules({ ...owner, generation: 1, source: text })
    expect(result.diagnostics).toEqual([])
    expect(result.artifact).toBeDefined()
    const published = { ...owner, ...result.artifact! }
    const graph = await app.mdx.acquireArtifact(published)
    expect(graph.entry).toBe(path)
    expect(graph.modules.map((module) => module.path).sort()).toEqual(
      [
        path,
        ...Object.keys(files)
          .filter((file) => file !== 'page.mdx')
          .map((file) => `${directory}/${file}`),
      ].sort(),
    )
    expect(graph.modules.find((module) => module.path === path)!.imports).toMatchObject({
      [`${prefix}child.mdx`]: { path: `${directory}/parts/child.mdx` },
      [`${prefix}card.jsx`]: { path: `${directory}/parts/card.jsx` },
      [`${prefix}label.js`]: { path: `${directory}/parts/label.js` },
    })
    for (const dependency of ['child.mdx', 'card.jsx'])
      expect(
        graph.modules.find((module) => module.path === `${directory}/parts/${dependency}`)!.imports,
      ).toMatchObject({ './label.js': { path: `${directory}/parts/label.js` } })
    return published
  }

  const initial = await healthy('notes/bundle/page.mdx', source, 'notes/bundle')
  await app.caller.notes.move({
    remote: REMOTE,
    moves: Object.keys(files).map((path) => ({
      from: `notes/bundle/${path}`,
      to: `archive/bundle/${path}`,
    })),
    folders: [{ from: 'notes/bundle', to: 'archive/bundle' }],
  })
  await expect(app.mdx.acquireArtifact(initial)).rejects.toThrow()
  for (const [path, text] of Object.entries(files)) {
    expect(await readFile(join(app.root, 'archive/bundle', path))).toEqual(Buffer.from(text))
    await expect(readFile(join(app.root, 'notes/bundle', path))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  }
  const relocated = await healthy('archive/bundle/page.mdx', source, 'archive/bundle')

  await app.caller.notes.move({
    remote: REMOTE,
    moves: [{ from: 'archive/bundle/page.mdx', to: 'inbox/page.mdx' }],
    folders: [],
  })
  await expect(app.mdx.acquireArtifact(relocated)).rejects.toThrow()
  expect(await readFile(join(app.root, 'inbox/page.mdx'))).toEqual(Buffer.from(source))
  const movedText = await app.caller.notes.read({ remote: REMOTE, path: 'inbox/page.mdx' })
  expect(movedText).toBe(source)
  const owner = await acquire('inbox/page.mdx')
  const failed = await app.mdx.compileModules({ ...owner, generation: 1, source: movedText })
  expect(failed.diagnostics.length).toBeGreaterThan(0)
  expect(failed.artifact).toBeUndefined()
  await app.mdx.releaseDiagnosticsLease(owner)

  const corrected = source.replaceAll('./parts/', '../archive/bundle/parts/')
  await app.caller.notes.write({ remote: REMOTE, path: 'inbox/page.mdx', text: corrected })
  expect(await app.caller.notes.read({ remote: REMOTE, path: 'inbox/page.mdx' })).toBe(corrected)
  await healthy('inbox/page.mdx', corrected, 'archive/bundle', '../archive/bundle/parts/')
  for (const [path, text] of Object.entries(files).filter(([path]) => path !== 'page.mdx'))
    expect(await readFile(join(app.root, 'archive/bundle', path))).toEqual(Buffer.from(text))
})
