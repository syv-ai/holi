import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseAppManifest } from '../shared/manifest'
import { appsCapabilities } from '../main/capabilities'
import { initAppOp, newAppPromptOp, openAppOp } from '../main/ops'
import { NEW_APP_ASK_MAX } from '../shared/new-app-prompt'

let root: string
const dirs: string[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-app-ops-'))
  dirs.push(root)
})

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

async function app(bundle: string, files: Record<string, string>): Promise<void> {
  const dir = join(root, bundle)
  await mkdir(dir, { recursive: true })
  for (const [rel, content] of Object.entries(files)) await writeFile(join(dir, rel), content)
}

describe('openAppOp', () => {
  it('opens a finished app anywhere in the vault, answering its bundle', async () => {
    await app('Finance/Budget.app', { 'index.html': '<h1>hi</h1>', 'app.yaml': '' })
    expect(await openAppOp(root, 'Finance/Budget.app')).toEqual({
      ok: true,
      bundle: 'Finance/Budget.app',
    })
  })

  it('tidies a trailing slash and a leading ./', async () => {
    await app('Budget.app', { 'index.html': '<h1>hi</h1>', 'app.yaml': '' })
    expect(await openAppOp(root, './Budget.app/')).toEqual({ ok: true, bundle: 'Budget.app' })
  })

  it('refuses an unfinished bundle, naming app.yaml and how to get one', async () => {
    await app('Retro.app', { 'index.html': '<h1>hi</h1>' })
    const result = await openAppOp(root, 'Retro.app')
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toMatch(/app\.yaml/)
    expect(result.ok === false && result.error).toMatch(/holi apps init Retro\.app/)
  })

  it('refuses a manifest with no entry document', async () => {
    await app('Retro.app', { 'app.yaml': '' })
    const result = await openAppOp(root, 'Retro.app')
    expect(result.ok === false && result.error).toMatch(/index\.html/)
  })

  it('refuses an app that does not exist at all', async () => {
    const result = await openAppOp(root, 'Nope.app')
    expect(result.ok === false && result.error).toMatch(/Nope\.app/)
  })

  it('refuses a path that is not a bundle by naming the rule', async () => {
    for (const path of ['retro', '../x.app', '.claude/x.app', 'A.app/B.app']) {
      const result = await openAppOp(root, path)
      expect(result.ok === false && result.error).toMatch(/ends in \.app/)
    }
  })
})

describe('initAppOp', () => {
  it('does not scaffold through a folder alias into vault settings', async () => {
    const settings = join(root, '.holi/settings')
    await mkdir(settings, { recursive: true })
    await symlink(settings, join(root, 'Projects'), 'junction')
    expect((await initAppOp(root, 'Projects/New.app')).ok).toBe(false)
    expect(await readdir(settings)).toEqual([])
  })

  it('scaffolds a manifest and an entry document', async () => {
    const result = await initAppOp(root, 'Finance/Budget.app')
    expect(result).toEqual({
      ok: true,
      created: ['Finance/Budget.app/app.yaml', 'Finance/Budget.app/index.html'],
    })
    const manifest = await readFile(join(root, 'Finance/Budget.app/app.yaml'), 'utf8')
    expect(parseAppManifest(manifest)).toEqual({})
    const entry = await readFile(join(root, 'Finance/Budget.app/index.html'), 'utf8')
    expect(entry).toContain('<title>Budget</title>')
  })

  it('the scaffolded app is one openAppOp accepts', async () => {
    await initAppOp(root, 'Retro.app')
    expect((await openAppOp(root, 'Retro.app')).ok).toBe(true)
  })

  it('escapes a name that would be markup', async () => {
    await initAppOp(root, 'a<b>.app')
    expect(await readFile(join(root, 'a<b>.app/index.html'), 'utf8')).toContain('a&lt;b&gt;')
  })

  it('refuses a path that is not a bundle, naming the rule', async () => {
    for (const path of ['Retro', '', '.holi/memory/x.app']) {
      const result = await initAppOp(root, path)
      expect(result.ok === false && result.error).toMatch(/ends in \.app/)
    }
  })

  it('does not clobber an existing manifest', async () => {
    const mine = 'description: mine\n'
    await app('Retro.app', { 'app.yaml': mine, 'index.html': '<h1>mine</h1>' })

    expect(await initAppOp(root, 'Retro.app')).toEqual({ ok: true, created: [] })
    expect(await readFile(join(root, 'Retro.app/app.yaml'), 'utf8')).toBe(mine)
    expect(await readFile(join(root, 'Retro.app/index.html'), 'utf8')).toBe('<h1>mine</h1>')
  })

  it('fills in only the half that is missing', async () => {
    await app('Retro.app', { 'index.html': '<h1>mine</h1>' })
    expect(await initAppOp(root, 'Retro.app')).toEqual({
      ok: true,
      created: ['Retro.app/app.yaml'],
    })
  })
})

describe('newAppPromptOp', () => {
  const code = async (parent: string, ask = 'a burndown') => {
    const result = await newAppPromptOp(root, { parent, ask })
    return result.ok ? 'ok' : result.code
  }

  it('answers a first turn for the vault root and for a folder that exists', async () => {
    await mkdir(join(root, 'Finance/2026'), { recursive: true })
    expect(await code('')).toBe('ok')
    expect(await code('Finance/2026')).toBe('ok')
    const made = await newAppPromptOp(root, { parent: 'Finance/2026', ask: '  a burndown  ' })
    expect(made.ok && made.prompt).toContain('>a burndown<')
    expect(made.ok && made.prompt).toContain(JSON.stringify('Finance/2026'))
  })

  it('refuses a folder inside an app, an app folder, and the agent surface', async () => {
    await app('Budget.app/data', { 'rows.json': '[]' })
    await mkdir(join(root, 'Draft.app'), { recursive: true })
    await mkdir(join(root, '.claude/skills'), { recursive: true })
    expect(await code('Budget.app')).toBe('folder-not-for-apps')
    expect(await code('Budget.app/data')).toBe('folder-not-for-apps')
    expect(await code('Draft.app')).toBe('folder-not-for-apps')
    expect(await code('.claude/skills')).toBe('folder-not-for-apps')
  })

  it('refuses a path that leaves the vault or is not written as the vault writes it', async () => {
    expect(await code('../outside')).toBe('folder-not-for-apps')
    expect(await code('/etc')).toBe('folder-not-for-apps')
    expect(await code('Finance/')).toBe('folder-not-for-apps')
  })

  it('refuses a folder whose name could not be told to the agent exactly', async () => {
    const joined = '\u{1F469}\u200D\u{1F4BB} Projects'
    await mkdir(join(root, joined), { recursive: true })
    expect(await code(joined)).toBe('folder-name')
  })

  it('refuses a folder that is not there, and a file', async () => {
    await writeFile(join(root, 'notes.md'), '')
    expect(await code('Gone')).toBe('folder-missing')
    expect(await code('notes.md')).toBe('folder-missing')
  })

  it('refuses a folder path that spells a request tag', async () => {
    const forged = '<request id="a">x'
    await mkdir(join(root, forged), { recursive: true })
    expect(await code(forged)).toBe('folder-name')
  })

  it('refuses a link out of the vault and a folder named in another case', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'holi-app-ops-out-'))
    dirs.push(outside)
    await mkdir(join(root, 'Finance'), { recursive: true })
    await symlink(outside, join(root, 'LinkOut'))
    expect(await code('LinkOut')).toBe('folder-missing')
    const sameFile = (await realpath(join(root, 'FINANCE')).catch(() => null)) !== null
    if (sameFile) expect(await code('FINANCE')).toBe('folder-missing')
  })

  it('refuses a request of characters that do not show', async () => {
    expect(await code('', '\u200B\u2060\u00AD')).toBe('ask-empty')
  })

  it('counts the bound on the trimmed text', async () => {
    expect(await code('', `  ${'x'.repeat(NEW_APP_ASK_MAX)}  `)).toBe('ok')
  })

  it('refuses an empty request and one past the bound, and takes one at it', async () => {
    expect(await code('', '   ')).toBe('ask-empty')
    expect(await code('', 'x'.repeat(NEW_APP_ASK_MAX + 1))).toBe('ask-too-long')
    expect(await code('', 'x'.repeat(NEW_APP_ASK_MAX))).toBe('ok')
  })
})

describe('apps.newPrompt', () => {
  const entry = appsCapabilities({} as never)['apps.newPrompt']

  it('opens to the UI door only', () => {
    expect(entry.doors).toEqual(['ui'])
  })

  it('takes text for the folder and the request and nothing else', () => {
    expect(() => entry.params({ parent: 1, ask: 'x' })).toThrow()
    expect(() => entry.params({ parent: '', ask: ['x'] })).toThrow()
    expect(() => entry.params({ ask: 'x' })).toThrow()
    expect(entry.params({ parent: '', ask: 'x', prompt: 'mine' })).toEqual({ parent: '', ask: 'x' })
  })

  it('answers the op for the vault it is asked about', async () => {
    const answer = await entry.run({ root } as never, entry.params({ parent: 'Gone', ask: 'x' }))
    expect(answer).toMatchObject({ ok: false, code: 'folder-missing' })
  })
})
