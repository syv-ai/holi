import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CapabilityContext } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import { taskCapabilities } from '../main/capabilities'
import { taskDoneOp } from '../main/task-done'

const TASK = '---\nstatus: todo\n---\n\n# Review plan\n'
const LINKED = ['task.linked.md', 'folder/task.plan.md']

let root: string
let ctx: CapabilityContext
const capabilities = taskCapabilities({ today: () => '2026-10-01' })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-linked-task-'))
  await mkdir(join(root, 'real'))
  await writeFile(join(root, 'real/task.plan.md'), TASK)
  await writeFile(join(root, 'task.own.md'), TASK)
  await symlink('real/task.plan.md', join(root, 'task.linked.md'))
  await symlink('real', join(root, 'folder'))
  ctx = {
    remote: 'ada/vault',
    root,
    bundle: null,
    snapshot: async () => ({}) as never,
    claims: async () => [],
    core: noCoreServices(),
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function expectUntouched(): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true })
  const links = entries.filter((e) => e.isSymbolicLink()).map((e) => e.name)
  expect(entries.map((e) => e.name).sort()).toEqual([
    'folder',
    'real',
    'task.linked.md',
    'task.own.md',
  ])
  expect(links.sort()).toEqual(['folder', 'task.linked.md'])
  expect(await readdir(join(root, 'real'))).toEqual(['task.plan.md'])
  expect(await readFile(join(root, 'real/task.plan.md'), 'utf8')).toBe(TASK)
  expect(await readFile(join(root, 'task.own.md'), 'utf8')).toBe(TASK)
}

describe('a task reached through a link', () => {
  it.each(LINKED)('is not completed: %s', async (path) => {
    await expect(taskDoneOp(root, path, '2026-10-01')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expectUntouched()
  })

  it.each(LINKED)('is not updated: %s', async (path) => {
    await expect(
      capabilities['tasks.update'].run(ctx, { path, patch: { priority: 'high' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expectUntouched()
  })

  it.each(LINKED)('is not moved: %s', async (path) => {
    await expect(
      capabilities['tasks.move'].run(ctx, { path, folder: 'ops' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expectUntouched()
  })

  it.each(LINKED)('is not deleted: %s', async (path) => {
    await expect(capabilities['tasks.delete'].run(ctx, { path })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expectUntouched()
  })
})

it('does not change or move a task on its way into a linked folder', async () => {
  await expect(
    capabilities['tasks.move'].run(ctx, { path: 'task.own.md', folder: 'folder', status: 'doing' }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expectUntouched()
})
