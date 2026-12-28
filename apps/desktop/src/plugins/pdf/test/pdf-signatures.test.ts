import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSignatureStore } from '../main/signatures'

let dir: string
const pathFor = () => join(dir, 'pdf-signatures.json')

const entry = (id: string) => ({
  id,
  createdAt: 1790000000000,
  signature: {
    creationType: 'upload',
    previewDataUrl: 'data:image/png;base64,AA==',
    imageData: 'AA==',
  },
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-signatures-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('createSignatureStore', () => {
  it('is empty before a signature has been made', async () => {
    expect(await createSignatureStore(pathFor()).read()).toBe('[]')
  })

  it('keeps what was written, across instances', async () => {
    const json = JSON.stringify([entry('a'), entry('b')])
    await createSignatureStore(pathFor()).write(json)

    expect(JSON.parse(await createSignatureStore(pathFor()).read())).toEqual([
      entry('a'),
      entry('b'),
    ])
  })

  it('refuses a write that is not a list, rather than replacing the file with it', async () => {
    const store = createSignatureStore(pathFor())
    await store.write(JSON.stringify([entry('a')]))

    await expect(store.write('{"id":"a"}')).rejects.toThrow(/list/)
    await expect(store.write('not json')).rejects.toThrow()
    expect(JSON.parse(await store.read())).toEqual([entry('a')])
  })

  it('drops an entry without an id and keeps the others', async () => {
    await writeFile(pathFor(), JSON.stringify([entry('a'), { createdAt: 1 }, 'x', entry('b')]))

    expect(JSON.parse(await createSignatureStore(pathFor()).read())).toEqual([
      entry('a'),
      entry('b'),
    ])
  })

  it('reads a corrupt file as empty rather than failing the viewer', async () => {
    await writeFile(pathFor(), '{ truncated')

    expect(await createSignatureStore(pathFor()).read()).toBe('[]')
  })

  it.each(['{ truncated', '{}', '[{"createdAt":1}]'])(
    'keeps damaged bytes on a direct save over %s',
    async (original) => {
      await writeFile(pathFor(), original)
      const store = createSignatureStore(pathFor())
      const next = JSON.stringify([entry('b')])
      await store.write(next)
      expect(await store.read()).toBe(next)
      const backups = (await readdir(dir)).filter((name) =>
        name.startsWith('pdf-signatures.json.unreadable-'),
      )
      expect(backups).toHaveLength(1)
      expect(await readFile(join(dir, backups[0]!), 'utf8')).toBe(original)
    },
  )

  it('keeps both drawings when the viewer collapses duplicate ids', async () => {
    const first = entry('same')
    const last = entry('same')
    last.signature.imageData = 'AQ=='
    const original = JSON.stringify([first, last])
    await writeFile(pathFor(), original)
    const store = createSignatureStore(pathFor())
    const saved = JSON.stringify([last, entry('new')])
    await store.write(saved)
    expect(await store.read()).toBe(saved)
    const backup = (await readdir(dir)).find((name) =>
      name.startsWith('pdf-signatures.json.unreadable-'),
    )
    expect(backup).toBeDefined()
    expect(await readFile(join(dir, backup!), 'utf8')).toBe(original)
  })

  it('leaves a newer signature file alone', async () => {
    const original = JSON.stringify({ version: 2, entries: [entry('a')] })
    await writeFile(pathFor(), original)
    const store = createSignatureStore(pathFor())
    await expect(store.read()).rejects.toThrow()
    await expect(store.write('[]')).rejects.toThrow()
    expect(await readFile(pathFor(), 'utf8')).toBe(original)
  })

  it('writes aside and renames, so a crash cannot leave a truncated file', async () => {
    const store = createSignatureStore(pathFor())
    await store.write(JSON.stringify([entry('a')]))

    expect(JSON.parse(await readFile(pathFor(), 'utf8'))).toEqual([entry('a')])
    await expect(readFile(`${pathFor()}.tmp`, 'utf8')).rejects.toThrow()
  })
})
