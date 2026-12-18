import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resourceRig } from './fixtures/mdx-router'

it('publishes local document images and media through compiler-generated resource bindings', async () => {
  const rig = await resourceRig()
  await writeFile(join(rig.root, 'cover.png'), Buffer.from([1, 2, 3]))
  await writeFile(join(rig.root, 'clip.mp4'), Buffer.from([4, 5, 6]))
  await writeFile(join(rig.root, 'sound.wav'), Buffer.from([7, 8, 9]))
  await writeFile(
    join(rig.root, 'view.jsx'),
    '<><img src="cover.png" /><video src="clip.mp4" /><audio src="sound.wav" /></>',
  )
  const lease = await rig.acquire()
  const result = await rig.mdx.compileModules({
    ...lease,
    generation: 1,
    source: "import View from './view.jsx'\n\n<View />",
  })
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  const graph = await rig.mdx.acquireArtifact({ ...lease, ...result.artifact! })
  expect(
    graph.resources
      .map(({ path, mime }) => ({ path, mime }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  ).toEqual([
    { path: 'clip.mp4', mime: 'video/mp4' },
    { path: 'cover.png', mime: 'image/png' },
    { path: 'sound.wav', mime: 'audio/wav' },
  ])
  expect(graph.modules.find(({ path }) => path === 'view.jsx')?.imports).toMatchObject({
    'holi:document-resource:0': { resource: 'cover.png' },
    'holi:document-resource:1': { resource: 'clip.mp4' },
    'holi:document-resource:2': { resource: 'sound.wav' },
  })
})

it('keeps direct binary imports and protected document paths unavailable', async () => {
  const rig = await resourceRig()
  const lease = await rig.acquire()
  await writeFile(join(rig.root, 'cover.png'), Buffer.from([1, 2, 3]))
  const direct = await rig.mdx.compileModules({
    ...lease,
    generation: 1,
    source: "import image from './cover.png'\n\n# Direct import",
  })
  expect(direct.diagnostics).not.toHaveLength(0)
  await writeFile(join(rig.root, 'USER.local.png'), Buffer.from([1, 2, 3]))
  await writeFile(join(rig.root, 'view.jsx'), '<img src="USER.local.png" />')
  const protectedPath = await rig.mdx.compileModules({
    ...lease,
    generation: 2,
    source: "import View from './view.jsx'\n\n<View />",
  })
  expect(protectedPath.diagnostics).not.toHaveLength(0)
  expect(protectedPath.artifact).toBeUndefined()
})
