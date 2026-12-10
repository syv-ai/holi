import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tasksMain } from '../src/plugins/tasks/main'
import {
  DEFAULT_HOOKS,
  vaultTransforms,
  readHookSettings,
} from '../src/main/vault/hooks/transforms'

let root: string
const dirs: string[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-hooksettings-'))
  dirs.push(root)
})

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function settings(json: string): Promise<void> {
  await mkdir(join(root, '.holi/settings'), { recursive: true })
  await writeFile(join(root, '.holi/settings/app.yaml'), json, 'utf8')
}

describe('the transform set', () => {
  it('is a short list in a fixed order, and this is not a hook framework', () => {
    expect(vaultTransforms([], tasksMain.transforms!).map((t) => t.name)).toEqual([
      'relink',
      'archive-done',
      'normalize-md',
      'shrink-images',
      'memory-index',
    ])
  })

  it("defaults core's transforms on", () => {
    expect(DEFAULT_HOOKS).toEqual({
      relink: true,
      'normalize-md': true,
      'shrink-images': true,
      'memory-index': true,
    })
  })

  it('keys the settings by the transform name, kebab and all', () => {
    for (const transform of vaultTransforms([], [])) {
      expect(Object.keys(DEFAULT_HOOKS)).toContain(transform.name)
    }
  })
})

describe('readHookSettings', () => {
  it('uses the defaults when there is no settings file', async () => {
    expect(await readHookSettings(root)).toEqual(DEFAULT_HOOKS)
  })

  it('lets a vault turn one on', async () => {
    await settings(JSON.stringify({ hooks: { 'archive-done': true } }))
    expect(await readHookSettings(root)).toEqual({ ...DEFAULT_HOOKS, 'archive-done': true })
  })

  it('lets a vault turn one off', async () => {
    await settings(JSON.stringify({ hooks: { relink: false } }))
    expect((await readHookSettings(root)).relink).toBe(false)
  })

  it('keeps unrelated settings out of it', async () => {
    await settings(JSON.stringify({ maxCommittedFileBytes: 500, hooks: { relink: false } }))
    expect(await readHookSettings(root)).toEqual({ ...DEFAULT_HOOKS, relink: false })
  })

  it('falls back to the defaults on malformed JSON, not to everything-off', async () => {
    await settings('{ not json')
    expect(await readHookSettings(root)).toEqual(DEFAULT_HOOKS)
  })

  it('ignores a non-boolean value rather than coercing it', async () => {
    await settings(JSON.stringify({ hooks: { relink: 'yes', 'archive-done': 1 } }))
    expect(await readHookSettings(root)).toEqual(DEFAULT_HOOKS)
  })

  it('keeps a transform name this build does not have, which only switches a transform that exists', async () => {
    await settings(JSON.stringify({ hooks: { 'rm-rf': true, relink: false } }))
    const result = await readHookSettings(root)
    expect(result).toEqual({ ...DEFAULT_HOOKS, relink: false, 'rm-rf': true })
  })

  it('ignores a hooks value that is not an object', async () => {
    await settings(JSON.stringify({ hooks: 'all' }))
    expect(await readHookSettings(root)).toEqual(DEFAULT_HOOKS)
  })

  it('cannot be told what a transform IS, only whether it runs', async () => {
    await settings(JSON.stringify({ hooks: { relink: { command: 'rm -rf /' } } }))
    expect(await readHookSettings(root)).toEqual(DEFAULT_HOOKS)
  })
})
