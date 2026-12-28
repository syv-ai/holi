import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isLocalOnlyPath } from '@holi/shared'
import { afterEach, describe, expect, it } from 'vitest'
import {
  SEED_STATE_FILE,
  readSeedState,
  recordSeeded,
  sha256,
  untouched,
} from '../src/main/vault/seed/state'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'holi-seed-state-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

const SKILL = '.claude/skills/vault-apps/SKILL.md'

describe('the state file itself', () => {
  it('lives at .holi/state/seed-state.local.json and never syncs', () => {
    expect(SEED_STATE_FILE).toBe('.holi/state/seed-state.local.json')
    expect(isLocalOnlyPath(SEED_STATE_FILE)).toBe(true)
  })

  it('reads as empty when it does not exist', async () => {
    expect(await readSeedState(await tempDir())).toEqual({ files: {} })
  })

  it('refuses to read corrupt state instead of treating it as missing', async () => {
    const root = await tempDir()
    await mkdir(join(root, '.holi/state'), { recursive: true })
    await writeFile(join(root, SEED_STATE_FILE), '{ not json')
    await expect(readSeedState(root)).rejects.toThrow(/seed-state.local.json/)
  })

  it.each([
    Buffer.from('{ not json'),
    Buffer.from('{"files":{"skill":{"sha":"' + sha256('before') + '","text":"after"}}}'),
    Buffer.from('{"files":{},"plugins":["agent",null]}'),
    Buffer.from('{"files":{},"release":[]}'),
    Buffer.concat([Buffer.from('{"files":{},"release":"'), Buffer.from([255]), Buffer.from('"}')]),
  ])('does not overwrite damaged state when recording a seed (%#)', async (original) => {
    const root = await tempDir()
    await mkdir(join(root, '.holi/state'), { recursive: true })
    await writeFile(join(root, SEED_STATE_FILE), original)
    await expect(recordSeeded(root, SKILL, 'replacement')).rejects.toThrow(SEED_STATE_FILE)
    expect(await readFile(join(root, SEED_STATE_FILE))).toEqual(original)
  })

  it('records the text it wrote, the base an update merges against', async () => {
    const root = await tempDir()
    await recordSeeded(root, SKILL, '# hello\n')
    expect((await readSeedState(root)).files).toEqual({
      [SKILL]: { sha: sha256('# hello\n'), text: '# hello\n' },
    })
  })

  it('keeps earlier records when a later one is written', async () => {
    const root = await tempDir()
    await recordSeeded(root, SKILL, '# a\n')
    await recordSeeded(root, '.claude/hooks/x.mjs', '# b\n')
    expect(Object.keys((await readSeedState(root)).files).sort()).toEqual([
      '.claude/hooks/x.mjs',
      SKILL,
    ])
  })
})

describe('untouched', () => {
  it('is true when the file on disk is exactly what Holi last wrote', async () => {
    const root = await tempDir()
    await recordSeeded(root, SKILL, '# hello\n')
    expect(untouched((await readSeedState(root)).files[SKILL], '# hello\n')).toBe(true)
  })

  it('is false when somebody edited the file', async () => {
    const root = await tempDir()
    await recordSeeded(root, SKILL, '# hello\n')
    expect(untouched((await readSeedState(root)).files[SKILL], '# hello, and mine\n')).toBe(false)
  })

  it('is false with no record at all', () => {
    expect(untouched(undefined, '# hello\n')).toBe(false)
  })
})
