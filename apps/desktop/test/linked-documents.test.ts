import {
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dailyNoteFilename } from '@holi/shared'
import { dirs, REMOTE, rig, TODAY } from './helpers/router-fixtures'
import { getOrCreateDaily } from '../src/main/vault/daily'
import { withFileLock } from '../src/main/vault/vault-files'

const at = (path: string) => ({ remote: REMOTE, path })

async function linked(files: Record<string, string>, links: Record<string, string>) {
  const rigged = await rig(files)
  const beside = `${rigged.root}-beside`
  dirs.push(beside)
  await mkdir(beside)
  await writeFile(join(beside, 'other.md'), 'beside the vault\n')
  for (const [path, target] of Object.entries(links)) {
    const link = join(rigged.root, path)
    await mkdir(dirname(link), { recursive: true })
    await symlink(target.replace('<beside>', beside).replace('<root>', rigged.root), link)
  }
  const text = (path: string) => readFile(join(rigged.root, path), 'utf8')
  const isLink = async (path: string) =>
    (await lstat(join(rigged.root, path))).isSymbolicLink() ? 'link' : 'file'
  return { ...rigged, beside, text, isLink }
}

describe('a link that leads to a file in the vault', () => {
  it.each([
    ['a link', { 'a.md': 'Notes/b.md' }, 'a.md'],
    ['an absolute link', { 'a.md': '<root>/Notes/b.md' }, 'a.md'],
    ['a link to a link', { 'a.md': 'c.md', 'c.md': 'Notes/b.md' }, 'a.md'],
    ['a linked folder', { Linked: 'Notes' }, 'Linked/b.md'],
    ['a folder linked to the vault', { Linked: '.' }, 'Linked/Notes/b.md'],
  ])('opens and saves through %s, which stays one', async (_name, links, path) => {
    const { caller, text, isLink } = await linked({ 'Notes/b.md': 'before\n' }, links)

    expect(await caller.notes.read(at(path))).toBe('before\n')
    await caller.notes.write({
      ...at(path),
      text: 'after\n',
      mustExist: true,
      expectedText: 'before\n',
    })

    expect(await text('Notes/b.md')).toBe('after\n')
    for (const link of Object.keys(links)) expect(await isLink(link)).toBe('link')
  })

  it('opens and saves the bytes of a linked file', async () => {
    const { caller, root, isLink } = await linked(
      { 'Files/b.pdf': 'old' },
      { 'a.pdf': 'Files/b.pdf' },
    )

    expect(Buffer.from(await caller.files.read(at('a.pdf'))).toString()).toBe('old')
    await caller.files.write({ ...at('a.pdf'), bytes: new Uint8Array([1, 2]) })

    expect([...(await readFile(join(root, 'Files/b.pdf')))]).toEqual([1, 2])
    expect(await isLink('a.pdf')).toBe('link')
  })

  it('saves a new note in a linked folder to the folder it leads to', async () => {
    const { caller, text } = await linked({ 'Notes/b.md': 'b\n' }, { Linked: 'Notes' })
    await caller.notes.write({ ...at('Linked/new.md'), text: 'new\n' })
    expect(await text('Notes/new.md')).toBe('new\n')
  })

  it('does not save over a target that changed since it was read', async () => {
    const { caller, text } = await linked({ 'b.md': 'before\n' }, { 'a.md': 'b.md' })
    await caller.notes.write({ ...at('b.md'), text: 'meanwhile\n' })
    await expect(
      caller.notes.write({ ...at('a.md'), text: 'after\n', expectedText: 'before\n' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await text('b.md')).toBe('meanwhile\n')
  })

  it('takes its turn with a save to the target itself', async () => {
    const { caller, root, text } = await linked({ 'b.md': 'before\n' }, { 'a.md': 'b.md' })
    let release = () => {}
    const direct = await readyLock(join(await realpath(root), 'b.md'), async () => {
      await new Promise<void>((resolve) => (release = resolve))
      await writeFile(join(root, 'b.md'), 'direct\n')
    })
    const through = caller.notes.write({
      ...at('a.md'),
      text: 'through\n',
      expectedText: 'before\n',
    })
    setTimeout(release, 50)
    await expect(through).rejects.toMatchObject({ code: 'CONFLICT' })
    await direct.done
    expect(await text('b.md')).toBe('direct\n')
  })
})

describe('a link Holi does not open', () => {
  it.each([
    ['out of the vault', { 'a.md': '<beside>/other.md' }, 'a.md'],
    [
      'out of the vault, by way of another link',
      { 'a.md': 'c.md', 'c.md': '<beside>/other.md' },
      'a.md',
    ],
    ['out of the vault, as a folder', { Linked: '<beside>' }, 'Linked/other.md'],
    ['to nothing', { 'a.md': 'gone.md' }, 'a.md'],
    ['to itself', { 'a.md': 'a.md' }, 'a.md'],
    ['to a folder', { 'a.md': 'Notes' }, 'a.md'],
    ['to the vault itself', { 'a.md': '.' }, 'a.md'],
    ['into .git', { 'a.md': '.git/config' }, 'a.md'],
    ['into .git, as a folder', { Linked: '.git' }, 'Linked/config'],
    ['to machine state', { 'a.md': '.holi/state/kept.json' }, 'a.md'],
    ['to a local file', { 'a.md': 'mine.local.md' }, 'a.md'],
    ['to a secret file', { 'a.md': '.env' }, 'a.md'],
  ])(
    'refuses one that leads %s, with the reason, and leaves both ends',
    async (_n, links, path) => {
      const { caller, root, beside, text, isLink } = await linked(
        {
          'Notes/b.md': 'b\n',
          'mine.local.md': 'mine\n',
          '.env': 'A=b\n',
          '.holi/state/kept.json': '{}\n',
        },
        links,
      )
      const config = await text('.git/config')
      const link = Object.keys(links)[0]!
      const target = await readlink(join(root, link))
      const refusal = { code: 'FORBIDDEN', message: expect.stringContaining(link) }

      await expect(caller.notes.read(at(path))).rejects.toMatchObject(refusal)
      await expect(caller.files.read(at(path))).rejects.toMatchObject(refusal)
      await expect(caller.notes.write({ ...at(path), text: 'x\n' })).rejects.toMatchObject(refusal)
      await expect(
        caller.files.write({ ...at(path), bytes: new Uint8Array([1]) }),
      ).rejects.toMatchObject(refusal)

      expect(await isLink(link)).toBe('link')
      expect(await readlink(join(root, link))).toBe(target)
      expect(await readFile(join(beside, 'other.md'), 'utf8')).toBe('beside the vault\n')
      expect(await text('.git/config')).toBe(config)
      expect(await text('mine.local.md')).toBe('mine\n')
      expect(await text('.env')).toBe('A=b\n')
      expect(await text('.holi/state/kept.json')).toBe('{}\n')
    },
  )

  it('refuses the save of an open note that became such a link', async () => {
    const { caller, root, beside, isLink } = await linked({ 'a.md': 'before\n' }, {})
    await rm(join(root, 'a.md'))
    await symlink(join(beside, 'other.md'), join(root, 'a.md'))
    await expect(
      caller.notes.write({
        ...at('a.md'),
        text: 'after\n',
        mustExist: true,
        expectedText: 'before\n',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await isLink('a.md')).toBe('link')
    expect(await readFile(join(beside, 'other.md'), 'utf8')).toBe('beside the vault\n')
  })

  it('refuses a save whose note becomes such a link while it waits its turn', async () => {
    const { caller, root, beside, isLink } = await linked({ 'a.md': 'before\n' }, {})
    const swap = await readyLock(join(await realpath(root), 'a.md'), async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      await rm(join(root, 'a.md'))
      await symlink(join(beside, 'other.md'), join(root, 'a.md'))
    })
    await expect(caller.notes.write({ ...at('a.md'), text: 'after\n' })).rejects.toThrow(/a\.md/)
    await swap.done
    expect(await isLink('a.md')).toBe('link')
    expect(await readFile(join(beside, 'other.md'), 'utf8')).toBe('beside the vault\n')
  })
})

it('a file keeps the standing of its own name in a linked folder', async () => {
  const { caller, text } = await linked({ 'Notes/mine.local.md': 'mine\n' }, { Linked: 'Notes' })
  expect(await caller.notes.read(at('Linked/mine.local.md'))).toBe('mine\n')
  await caller.notes.write({ ...at('Linked/mine.local.md'), text: 'more\n' })
  expect(await text('Notes/mine.local.md')).toBe('more\n')
})

it('restoring an old version does not write through a link', async () => {
  const { caller, root, text, isLink } = await linked({ 'b.md': 'b\n', 'a.md': 'a\n' }, {})
  await caller.vaults.open({ remote: REMOTE })
  const [version] = await caller.history.list({ path: 'a.md' })
  await rm(join(root, 'a.md'))
  await symlink('b.md', join(root, 'a.md'))
  await expect(caller.history.restore({ ...at('a.md'), sha: version!.sha })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  expect(await isLink('a.md')).toBe('link')
  expect(await text('b.md')).toBe('b\n')
})

it('a daily note that is a link is there already', async () => {
  const daily = dailyNoteFilename(TODAY)
  const { root, isLink } = await linked({}, { [daily]: 'gone.md' })
  expect(await getOrCreateDaily(root, TODAY)).toEqual({ path: daily, created: false })
  expect(await isLink(daily)).toBe('link')
})

async function readyLock(abs: string, work: () => Promise<void>): Promise<{ done: Promise<void> }> {
  let started = () => {}
  const ready = new Promise<void>((resolve) => (started = resolve))
  const done = withFileLock(abs, async () => {
    started()
    await work()
  })
  await ready
  return { done }
}
