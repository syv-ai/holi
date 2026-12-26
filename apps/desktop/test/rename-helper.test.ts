import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { SCRATCHPAD_PATH } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { moveNotes } from '../src/main/vault/move'
import { renameNote } from '../src/main/vault/rename'
import { withFileLock } from '../src/main/vault/vault-files'

const dirs: string[] = []
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

async function vault(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'holi-rn-'))
  dirs.push(root)
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true })
    await writeFile(join(root, rel), text, 'utf8')
  }
  return root
}

describe('renameNote', () => {
  it('leaves references and the source alone for a dangling destination link', async () => {
    const root = await vault({ 'old.md': 'body', 'ref.md': '[[old.md]]' })
    await symlink('missing', join(root, 'new.md'))
    await expect(renameNote(root, 'old.md', 'new.md', { share: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(await readFile(join(root, 'ref.md'), 'utf8')).toBe('[[old.md]]')
    expect(await readFile(join(root, 'old.md'), 'utf8')).toBe('body')
  })

  it('rewrites a linking note under its lock, keeping a save made meanwhile', async () => {
    const root = await vault({ 'old.md': 'body', 'ref.md': 'see [[old.md]]' })
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const save = withFileLock((await exactPath(root, 'ref.md'))!, async () => {
      await gate
      await writeFile(join(root, 'ref.md'), 'saved [[old.md]]', 'utf8')
    })
    const rename = renameNote(root, 'old.md', 'new.md', { share: false })
    await new Promise((r) => setTimeout(r, 50))
    open()
    await Promise.all([save, rename])
    expect(await readFile(join(root, 'ref.md'), 'utf8')).toBe('saved [[new.md]]')
  })

  it('waits for a folder move under way, so neither undoes the other', async () => {
    const root = await vault({ 't.md': 'task', 'd.md': 'done, see [[t.md]]' })
    await Promise.all([
      moveNotes(root, [{ from: 'd.md', to: 'archive/d.md' }], { share: false }),
      renameNote(root, 't.md', 'lane/t.md', { share: false }),
    ])
    expect(await readFile(join(root, 'archive/d.md'), 'utf8')).toBe('done, see [[lane/t.md]]')
    await expect(readFile(join(root, 'd.md'), 'utf8')).rejects.toThrow()
  })

  it('refuses a note reached through a linked folder, and changes nothing', async () => {
    const root = await vault({ 'real/a.md': 'body', 'ref.md': 'see [[folder/a.md]]' })
    await symlink('real', join(root, 'folder'))
    await expect(renameNote(root, 'folder/a.md', 'a.md', { share: false })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(await readFile(join(root, 'real/a.md'), 'utf8')).toBe('body')
    expect(await readFile(join(root, 'ref.md'), 'utf8')).toBe('see [[folder/a.md]]')
  })

  it('moves the file and rewrites inbound links, returning the referrers', async () => {
    const root = await vault({
      'old.md': 'the body',
      'ref.md': 'see [[old.md]] and again [[old.md]]',
    })
    const result = await renameNote(root, 'old.md', 'sub/new.md', { share: false })

    expect(result).toEqual({ rewritten: [{ path: 'ref.md', count: 2 }] })
    await expect(readFile(join(root, 'old.md'), 'utf8')).rejects.toThrow()
    expect(await readFile(join(root, 'sub/new.md'), 'utf8')).toBe('the body')
    expect(await readFile(join(root, 'ref.md'), 'utf8')).toBe(
      'see [[sub/new.md]] and again [[sub/new.md]]',
    )
  })

  it('does not rewrite the scratchpad as an incidental rename referrer', async () => {
    const bytes = Buffer.from('[[old.md]]  \nno final newline')
    const root = await vault({ [SCRATCHPAD_PATH]: '', 'old.md': 'body' })
    await writeFile(join(root, SCRATCHPAD_PATH), bytes)

    const result = await renameNote(root, 'old.md', 'new.md', { share: false })
    expect(result.rewritten).toEqual([])
    expect(await readFile(join(root, SCRATCHPAD_PATH))).toEqual(bytes)
  })

  it("takes the note's comment threads along, merging with any left at the destination", async () => {
    const thread = (id: string) =>
      `{"threads":{"${id}":{"anchor":{"quote":"x","prefix":"","suffix":"","line":1},"comments":{}}}}\n`
    const root = await vault({
      'old.md': 'the body',
      '.holi/comments/old.md.json': thread('mine'),
      '.holi/comments/new.md.json': thread('kept'),
    })
    await renameNote(root, 'old.md', 'new.md', { share: false })
    await expect(readFile(join(root, '.holi/comments/old.md.json'), 'utf8')).rejects.toThrow()
    const moved = JSON.parse(await readFile(join(root, '.holi/comments/new.md.json'), 'utf8'))
    expect(Object.keys(moved.threads).sort()).toEqual(['kept', 'mine'])
  })
})
