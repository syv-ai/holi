import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDocumentAssociations } from '../main/claude/document-associations'

const filename = 'holi-document-associations.json'

describe('durable Claude document associations', () => {
  it('serializes concurrent activations without losing associations and isolates vault configs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-associations-'))
    try {
      const first = await openDocumentAssociations(root)
      const second = await openDocumentAssociations(root)
      await Promise.all([
        first.set('1234abcd', 'notes/First.md'),
        second.set('5678abcd', 'notes/Second.md'),
      ])
      const reopened = await openDocumentAssociations(root)
      expect(reopened.get('1234abcd')).toBe('notes/First.md')
      expect(reopened.get('5678abcd')).toBe('notes/Second.md')
      expect(
        (await openDocumentAssociations(join(root, 'other-vault'))).get('1234abcd'),
      ).toBeUndefined()
      await reopened.delete('1234abcd')
      expect((await openDocumentAssociations(root)).get('1234abcd')).toBeUndefined()
      expect((await openDocumentAssociations(root)).get('5678abcd')).toBe('notes/Second.md')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('never publishes failed writes, cleans temporary files, and accepts a subsequent write', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-association-failure-'))
    const file = join(root, filename)
    try {
      const store = await openDocumentAssociations(root)
      await store.set('1234abcd', 'notes/Original.md')
      // An unreadable destination cannot be treated as an empty store.
      await rename(file, `${file}.saved`)
      await mkdir(file)
      await expect(store.set('5678abcd', 'notes/New.md')).rejects.toThrow()
      expect(store.get('5678abcd')).toBeUndefined()
      expect(store.get('1234abcd')).toBe('notes/Original.md')
      expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
      await rm(file, { recursive: true })
      await rename(`${file}.saved`, file)
      await store.set('5678abcd', 'notes/New.md')
      await expect(store.set('1234abcd', 'notes/Replacement.md')).rejects.toThrow()
      expect(store.get('1234abcd')).toBe('notes/Original.md')
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        '1234abcd': 'notes/Original.md',
        '5678abcd': 'notes/New.md',
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('refuses unsafe persisted and incoming document paths without writing over them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-association-safety-'))
    try {
      const store = await openDocumentAssociations(root)
      for (const path of [
        '../secret.md',
        'a/../b.md',
        'C:\\private.md',
        '.holi/memory/fact.md',
        'USER.local.md',
        '.pi/state.md',
        'notes/file.txt',
      ]) {
        await expect(store.set('1234abcd', path)).rejects.toThrow()
        const text = JSON.stringify({ '1234abcd': path })
        await writeFile(join(root, filename), text)
        await expect(openDocumentAssociations(root)).rejects.toThrow()
        expect(await readFile(join(root, filename), 'utf8')).toBe(text)
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
