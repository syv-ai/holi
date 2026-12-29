import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOLIS_DIR } from '@holi/shared'
import { afterEach, describe, expect, it } from 'vitest'
import { applyDream, parseDreamPreview, previewDream } from '../main/dream-memory'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-dream-memory-')))
  roots.push(root)
  const dir = `${HOLIS_DIR}/test-holi`
  await mkdir(join(root, dir), { recursive: true })
  return { root, dir, file: join(root, dir, 'MEMORY.md') }
}

describe('dream memory', () => {
  it('archives only selected dated facts and appends validated additions', () => {
    const memory = '- keep this personal note\n- 2026-01-02 · old choice\n'
    const preview = previewDream(
      memory,
      JSON.stringify({ archive: [1], add: ['use dark mode'] }),
      '2026-01-03',
    )

    expect(preview).toEqual({
      before: memory,
      after: '- keep this personal note\n- 2026-01-03 · use dark mode\n',
      archived: ['- 2026-01-02 · old choice'],
      reply: '{"archive":[1],"add":["use dark mode"]}',
      date: '2026-01-03',
    })
  })

  it('preserves human-authored whitespace and skips an empty proposal', () => {
    const memory = '- keep this personal note  \n'

    expect(previewDream(memory, '{"archive":[],"add":[]}', '2026-01-03')).toBeNull()
    expect(
      previewDream(memory, '{"archive":[],"add":["new preference"]}', '2026-01-03')?.after,
    ).toBe('- keep this personal note  \n- 2026-01-03 · new preference\n')
  })

  it('does not retain an unredacted secret in the preview reply', () => {
    const preview = previewDream(
      '',
      '{"archive":[],"add":["token ghp_123456789012345678901234567890123456"]}',
      '2026-01-03',
    )

    expect(preview?.reply).not.toContain('ghp_123456789012345678901234567890123456')
  })

  it('accepts a preview identifier from its caller', () => {
    const preview = previewDream(
      '- 2026-01-02 · old choice\n',
      '{"archive":[],"add":["new preference"]}',
      '2026-01-03',
    )!

    expect(parseDreamPreview({ ...preview, id: 'preview-1' })).toEqual(preview)
  })

  it('creates a missing memory file from a reviewed proposal', async () => {
    const { root, dir, file } = await fixture()
    const preview = previewDream('', '{"archive":[],"add":["new preference"]}', '2026-01-03')!

    await applyDream(root, dir, preview)

    await expect(readFile(file, 'utf8')).resolves.toBe(preview.after)
  })

  it('does not replace a memory file created after the preview', async () => {
    const { root, dir, file } = await fixture()
    const preview = previewDream('', '{"archive":[],"add":["new preference"]}', '2026-01-03')!
    await writeFile(file, '- 2026-01-03 · another change\n', { flag: 'wx' })

    await expect(applyDream(root, dir, preview)).rejects.toThrow(/changed/)
    await expect(readFile(file, 'utf8')).resolves.toBe('- 2026-01-03 · another change\n')
  })

  it('rejects invalid archive indices and forged previews', () => {
    const memory = '- 2026-01-02 · old choice\n'

    expect(previewDream(memory, '{"archive":[1],"add":[]}', '2026-01-03')).toBeNull()
    expect(
      parseDreamPreview({
        before: memory,
        after: 'forged',
        archived: [],
        reply: '{"archive":[],"add":[]}',
        date: '2026-01-03',
      }),
    ).toBeUndefined()
  })
})
