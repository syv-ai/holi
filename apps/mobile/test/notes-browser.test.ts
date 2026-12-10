import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVaultStorage } from '../app/vault-storage'
import { createNotesBrowser } from '../app/notes-browser'
import { nodeFiles } from './native-files-node'

const roots: string[] = []
async function root() {
  const path = await mkdtemp(join(tmpdir(), 'holi-notes-browser-'))
  roots.push(path)
  return path
}
afterEach(async () =>
  Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))),
)

describe('notes browser', () => {
  it('loads and browses on native runtimes without Intl', async () => {
    const base = await root()
    await writeFile(join(base, 'zeta.md'), 'last')
    await writeFile(join(base, 'Alpha.md'), 'first')
    vi.stubGlobal('Intl', undefined)
    try {
      vi.resetModules()
      const { createNotesBrowser: nativeBrowser } = await import('../app/notes-browser')
      const browser = nativeBrowser(
        createVaultStorage(nodeFiles, { remote: 'holi/native', root: base }),
      )
      expect(await browser.folder(null)).toEqual({ folders: [], notes: ['Alpha.md', 'zeta.md'] })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists immediate folders and public markdown notes with exact source text', async () => {
    const base = await root()
    await mkdir(join(base, 'Empty'))
    await mkdir(join(base, 'Assets'))
    await writeFile(join(base, 'Assets', 'image.png'), new Uint8Array([0, 1]))
    await mkdir(join(base, 'nested'))
    const bytes = new TextEncoder().encode('\uFEFF---\r\ntitle: 雪\r\n---\r\n[[Link]]\r\n')
    await writeFile(join(base, 'nested', '同名.md'), bytes)
    await writeFile(join(base, 'same.md'), 'root')
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/notes', root: base }),
    )
    expect(await browser.folder(null)).toEqual({
      folders: ['Assets', 'Empty', 'nested'],
      notes: ['same.md'],
    })
    expect(await browser.folder('nested')).toEqual({ folders: [], notes: ['nested/同名.md'] })
    expect(await browser.note('nested/同名.md')).toEqual({
      path: 'nested/同名.md',
      text: '\uFEFF---\r\ntitle: 雪\r\n---\r\n[[Link]]\r\n',
    })
    expect(new Uint8Array(await readFile(join(base, 'nested', '同名.md')))).toEqual(bytes)
  })

  it('recovers from a real enumeration error on retry', async () => {
    const base = await root()
    await writeFile(join(base, 'ok.md'), 'ready')
    let fail = true
    const adapter = {
      ...nodeFiles,
      async list(path: string) {
        if (fail) {
          fail = false
          throw new Error('temporary filesystem failure')
        }
        return nodeFiles.list(path)
      },
    }
    const browser = createNotesBrowser(
      createVaultStorage(adapter, { remote: 'holi/retry', root: base }),
    )
    await expect(browser.folder(null)).rejects.toThrow('temporary filesystem failure')
    expect(await browser.folder(null)).toEqual({ folders: [], notes: ['ok.md'] })
  })

  it('rejects file-as-folder and missing paths and excludes private entries', async () => {
    const base = await root()
    await mkdir(join(base, '.private'))
    await writeFile(join(base, '.private', 'hidden.md'), 'hidden')
    await mkdir(join(base, '.git'))
    await writeFile(join(base, '.git', 'ignored.md'), 'x')
    await writeFile(join(base, 'private.local.md'), 'x')
    await writeFile(join(base, '.env'), 'x')
    await writeFile(join(base, 'asset.bin'), new Uint8Array([1]))
    await writeFile(join(base, 'file.md'), 'x')
    const outside = await root()
    await writeFile(join(outside, 'escaped.md'), 'x')
    await symlink(outside, join(base, 'linked'))
    const browser = createNotesBrowser(
      createVaultStorage(nodeFiles, { remote: 'holi/private', root: base }),
    )
    expect(await browser.folder(null)).toEqual({ folders: [], notes: ['file.md'] })
    await expect(browser.folder('.private')).rejects.toThrow()
    await expect(browser.note('.private/hidden.md')).rejects.toThrow()
    await expect(browser.folder('file.md')).rejects.toThrow()
    await expect(browser.folder('missing')).rejects.toThrow()
    await expect(browser.note('linked/escaped.md')).rejects.toThrow()
  })
})
