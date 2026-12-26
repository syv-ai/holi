import {
  ICONS_FILE,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  THEME_FILE,
  THEME_LOCAL_FILE,
  parseSettingsText,
  parseVaultTheme,
  withIcon,
} from '@holi/shared'
import { existsSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureSeeded } from '../src/main/vault/seed/seed'
import { writeVaultSettings } from '../src/main/vault/settings'
import { updateSettingsFile } from '../src/main/vault/settings-file'
import { resetVaultTheme, writeVaultTheme } from '../src/main/vault/theme'
import { createDeliveredLog } from '../src/plugins/tasks/main/reminders/delivered-log'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'holi-settings-file-'))
  await mkdir(join(root, '.holi/settings'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const at = (file: string) => join(root, file)
const textOf = (file: string) => readFile(at(file), 'utf8')
const marks = () => createDeliveredLog(() => root)

const HALF_TYPED = 'editorFont: "mono\nkeep: me\n'
const HALF_TYPED_CSS = "[data-theme='dark'] {\n  --primary: #111111;\n"
const conflicted = (ours: string, theirs: string) =>
  `<<<<<<< HEAD\n${ours}\n=======\n${theirs}\n>>>>>>> origin/main\n`

interface Writer {
  name: string
  file: string
  write: () => Promise<void> | void
}

const yamlWriters: Writer[] = [
  {
    name: 'a shared setting',
    file: SETTINGS_FILE,
    write: () => writeVaultSettings(root, { committed: { dailyNotes: false } }),
  },
  {
    name: 'a setting on this machine',
    file: SETTINGS_LOCAL_FILE,
    write: () => writeVaultSettings(root, { local: { colorScheme: 'dark' } }),
  },
  {
    name: 'a plugin switch',
    file: PLUGINS_FILE,
    write: () => writeVaultSettings(root, { committed: { plugins: { pdf: true } } }),
  },
  {
    name: 'a plugin switch on this machine',
    file: PLUGINS_LOCAL_FILE,
    write: () => writeVaultSettings(root, { local: { plugins: { pdf: false } } }),
  },
  {
    name: 'a reminder mark',
    file: SETTINGS_LOCAL_FILE,
    write: () => marks().markDelivered('o/r', 'task.a.md', '2026-07-28T09:00'),
  },
  {
    name: 'an overdue mark',
    file: SETTINGS_LOCAL_FILE,
    write: () => marks().markFallback('o/r', 'task.a.md', '2026-07-28'),
  },
]

const themeWriters: Writer[] = [
  {
    name: 'a shared theme token',
    file: THEME_FILE,
    write: () => writeVaultTheme(root, 'committed', { dark: { brand: '#222222' } }),
  },
  {
    name: 'a theme token on this machine',
    file: THEME_LOCAL_FILE,
    write: () => writeVaultTheme(root, 'local', { dark: { brand: '#222222' } }),
  },
  {
    name: 'a theme reset',
    file: THEME_FILE,
    write: () => resetVaultTheme(root, 'light'),
  },
]

const unparseable = [
  ...yamlWriters.flatMap((writer) => [
    { ...writer, fault: 'half-typed', text: HALF_TYPED },
    { ...writer, fault: 'conflicted', text: conflicted('keep: ours', 'keep: theirs') },
    { ...writer, fault: 'not a mapping', text: '- keep\n- me\n' },
  ]),
  ...themeWriters.flatMap((writer) => [
    { ...writer, fault: 'half-typed', text: HALF_TYPED_CSS },
    {
      ...writer,
      fault: 'conflicted',
      text: `[data-theme='dark'] {\n${conflicted('  --primary: #111111;', '  --primary: #333333;')}}\n`,
    },
  ]),
]

const attempt = async (write: Writer['write']): Promise<unknown> => {
  try {
    await write()
    return null
  } catch (error) {
    return error
  }
}

const refusalOf = (writer: Writer, reason: string) =>
  writer.name.endsWith('mark')
    ? expect.any(Error)
    : expect.objectContaining({ file: writer.file, reason })

describe('a settings file Holi cannot read', () => {
  it.each(unparseable)('is left as it is by $name when $fault', async ({ text, ...writer }) => {
    const { file, write } = writer
    await writeFile(at(file), text)
    const refusal = await attempt(write)
    expect(await textOf(file)).toBe(text)
    expect(refusal).toEqual(refusalOf(writer, 'unparseable'))
    expect((await readdir(dirname(at(file)))).filter((name) => name.startsWith('.'))).toEqual([])
  })

  it
    .skipIf(process.platform === 'win32' || process.getuid?.() === 0)
    .each([...yamlWriters, ...themeWriters])(
    'is left as it is by $name without permission to read it',
    async (writer) => {
      const { file, write } = writer
      const text = file.endsWith('.css') ? `${HALF_TYPED_CSS}}\n` : 'keep: me\n'
      await writeFile(at(file), text)
      await chmod(at(file), 0o000)
      const refusal = await attempt(write)
      await chmod(at(file), 0o600)
      expect(await textOf(file)).toBe(text)
      expect(refusal).toEqual(refusalOf(writer, 'unreadable'))
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'is not seeded again without permission to read it',
    async () => {
      await writeFile(at(SETTINGS_LOCAL_FILE), 'keep: me\n')
      await chmod(at(SETTINGS_LOCAL_FILE), 0o000)
      await ensureSeeded(root, [
        { id: 'core', once: { [SETTINGS_LOCAL_FILE]: '# seeded' }, shipped: {} },
      ])
      await chmod(at(SETTINGS_LOCAL_FILE), 0o600)
      expect(await textOf(SETTINGS_LOCAL_FILE)).toBe('keep: me\n')
    },
  )

  it.each(yamlWriters)('is written by $name once it is corrected', async ({ file, write }) => {
    await writeFile(at(file), HALF_TYPED)
    await attempt(write)
    await writeFile(at(file), 'keep: me\n')
    await write()
    const saved = parseSettingsText(await textOf(file))
    expect(saved.keep).toBe('me')
    expect(Object.keys(saved)).toHaveLength(2)
  })
})

describe.skipIf(process.platform === 'win32')('a settings file behind a link', () => {
  const writers: Writer[] = [
    ...yamlWriters,
    ...themeWriters.filter(({ name }) => name !== 'a theme reset'),
    {
      name: 'an icon',
      file: ICONS_FILE,
      write: () => updateSettingsFile(root, ICONS_FILE, (text) => withIcon(text, 'a.md', '🌱')),
    },
  ]

  it.each(
    writers.flatMap((writer) => [
      { ...writer, link: writer.file, target: 'elsewhere' },
      { ...writer, link: '.holi/settings', target: `elsewhere/${basename(writer.file)}` },
    ]),
  )('is left as it is by $name when $link is a link', async ({ link, target, ...writer }) => {
    const text = writer.file.endsWith('.css') ? `${HALF_TYPED_CSS}}\n` : 'keep: me\n'
    await mkdir(dirname(at(target)), { recursive: true })
    await writeFile(at(target), text)
    await rm(at(link), { recursive: true, force: true })
    await symlink(at('elsewhere'), at(link))
    const refusal = await attempt(writer.write)
    expect(refusal).toEqual(refusalOf(writer, 'linked'))
    expect(await textOf(target)).toBe(text)
    expect((await lstat(at(link))).isSymbolicLink()).toBe(true)
  })
})

describe('a settings file with nothing in it', () => {
  it.each(
    [...yamlWriters, ...themeWriters].flatMap((writer) => [
      { ...writer, state: 'missing', text: null },
      { ...writer, state: 'empty', text: '' },
      { ...writer, state: 'only comments', text: writer.file.endsWith('.css') ? '/* a */' : '# a' },
      ...(writer.file.endsWith('.css')
        ? []
        : [
            { ...writer, state: 'only comments with CRLF', text: '# a\r\n\r\n  # b\r\n' },
            { ...writer, state: 'a byte order mark and comments', text: '\uFEFF# a\r\n' },
          ]),
      ...(writer.file.endsWith('.css') || writer.name.endsWith('mark')
        ? []
        : [{ ...writer, state: 'only a document marker', text: '\uFEFF---\r\n# a\r\n' }]),
    ]),
  )('takes $name when $state', async ({ file, write, text }) => {
    if (text !== null) await writeFile(at(file), text)
    await write()
    const saved = await textOf(file)
    if (file.endsWith('.css')) expect(parseVaultTheme(saved)).not.toBeNull()
    else expect(Object.keys(parseSettingsText(saved))).toHaveLength(1)
  })
})

describe('a theme file with something around its blocks', () => {
  const dark = "[data-theme='dark'] {\n  --primary: #111111;\n}\n"
  const light = "[data-theme='light'] {\n  --primary: #eeeeee;\n}\n"
  const write = () => writeVaultTheme(root, 'local', { dark: { brand: '#222222' } })

  it.each([
    { around: 'a semicolon at the end', text: `${dark}${light};\n` },
    { around: 'an extra closing brace', text: `${dark}}\n${light}}\n` },
    { around: 'a media query', text: `@media screen {\n${dark}${light}}\n` },
    { around: 'an unclosed comment at the end', text: `${dark}${light}/* note\n` },
  ])('keeps both blocks with $around', async ({ text }) => {
    await writeFile(at(THEME_LOCAL_FILE), text)
    await write()
    expect(parseVaultTheme(await textOf(THEME_LOCAL_FILE))).toEqual({
      dark: { primary: '#111111', brand: '#222222' },
      light: { primary: '#eeeeee' },
    })
  })

  it.each([
    { around: 'a semicolon between them', text: `${dark};\n${light}` },
    { around: 'an import above them', text: `@import "a.css";\n${dark}${light}` },
    { around: 'an unclosed comment above them', text: `/* note\n${dark}${light}` },
    { around: 'a token above them', text: `--brand: #ffffff;\n${dark}${light}` },
    { around: 'a token below them', text: `${dark}${light}--brand: #ffffff;\n` },
    { around: 'a selector without quotes', text: `[data-theme=dark] { --primary: #111111; }\n` },
    { around: 'a selector Holi does not read', text: `:root { --mine: 1px; }\n${dark}` },
  ])('is left as it is with $around', async ({ text }) => {
    await writeFile(at(THEME_LOCAL_FILE), text)
    const refusal = await attempt(write)
    expect(refusal).toMatchObject({ file: THEME_LOCAL_FILE, reason: 'unparseable' })
    expect(await textOf(THEME_LOCAL_FILE)).toBe(text)
  })
})

describe('a write to several settings files', () => {
  const write = () =>
    writeVaultSettings(root, { committed: { dailyNotes: false }, local: { colorScheme: 'dark' } })

  it('reports a refusal once the other file is written', async () => {
    await writeFile(at(SETTINGS_FILE), HALF_TYPED)
    const written = await write().then(
      () => null,
      () => existsSync(at(SETTINGS_LOCAL_FILE)),
    )
    expect(written).toBe(true)
  })

  it('names every file it refused', async () => {
    await writeFile(at(SETTINGS_FILE), HALF_TYPED)
    await writeFile(at(SETTINGS_LOCAL_FILE), HALF_TYPED)
    const refusal = await attempt(write)
    expect(refusal).toMatchObject({
      code: 'UNAVAILABLE',
      message: expect.stringContaining(SETTINGS_FILE),
    })
    expect((refusal as Error).message).toContain(SETTINGS_LOCAL_FILE)
  })
})

describe('writes to one settings file at the same time', () => {
  async function whileWritingASetting(change: () => Promise<void> | void) {
    let entered!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => (entered = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    let calls = 0
    const setting = writeVaultSettings(
      root,
      { local: { colorScheme: 'dark' } },
      {
        beforeWrite: async () => {
          calls += 1
          if (calls !== 2) return
          entered()
          await gate
        },
      },
    )
    await started
    await change()
    release()
    return attempt(() => setting)
  }

  it('keeps a setting and a reminder mark made while the setting is being written', async () => {
    const failure = await whileWritingASetting(() =>
      marks().markDelivered('o/r', 'task.a.md', '2026-07-28T09:00'),
    )
    expect(failure).toBeNull()
    expect(parseSettingsText(await textOf(SETTINGS_LOCAL_FILE))).toEqual({
      colorScheme: 'dark',
      reminders: { 'task.a.md': '2026-07-28T09:00' },
    })
  })

  it('keeps a setting when a reminder mark lands as its file is put in place', async () => {
    let lost = 0
    for (let round = 0; round < 20; round += 1) {
      await rm(at(SETTINGS_LOCAL_FILE), { force: true })
      let calls = 0
      let marked!: () => void
      const mark = new Promise<void>((resolve) => (marked = resolve))
      await writeVaultSettings(
        root,
        { local: { colorScheme: 'dark' } },
        {
          beforeWrite: () => {
            calls += 1
            if (calls !== 4) return
            setImmediate(() => {
              marks().markDelivered('o/r', 'task.a.md', '2026-07-28T09:00')
              marked()
            })
          },
        },
      )
      await mark
      const saved = parseSettingsText(await textOf(SETTINGS_LOCAL_FILE))
      expect(saved.reminders).toEqual({ 'task.a.md': '2026-07-28T09:00' })
      if (saved.colorScheme !== 'dark') lost += 1
    }
    expect(lost).toBe(0)
  })

  it('keeps what a person saved while the setting is being written', async () => {
    await writeFile(at(SETTINGS_LOCAL_FILE), 'editorFont: serif\n')
    const failure = await whileWritingASetting(() =>
      writeFile(at(SETTINGS_LOCAL_FILE), 'editorFont: mono\n'),
    )
    expect(failure).toBeNull()
    expect(parseSettingsText(await textOf(SETTINGS_LOCAL_FILE))).toEqual({
      colorScheme: 'dark',
      editorFont: 'mono',
    })
  })

  it('refuses when a person saved a mistake while the setting is being written', async () => {
    const failure = await whileWritingASetting(() => writeFile(at(SETTINGS_LOCAL_FILE), HALF_TYPED))
    expect(failure).toMatchObject({ file: SETTINGS_LOCAL_FILE, reason: 'unparseable' })
    expect(await textOf(SETTINGS_LOCAL_FILE)).toBe(HALF_TYPED)
  })

  it('refuses invalid UTF-8 without changing the original bytes', async () => {
    const bytes = Buffer.from([
      0x64, 0x61, 0x69, 0x6c, 0x79, 0x4e, 0x6f, 0x74, 0x65, 0x73, 0x3a, 0x20, 0xff,
    ])
    await writeFile(at(SETTINGS_FILE), bytes)
    await expect(
      writeVaultSettings(root, { committed: { dailyNotes: false } }),
    ).rejects.toMatchObject({
      file: SETTINGS_FILE,
      reason: 'unreadable',
    })
    expect(await readFile(at(SETTINGS_FILE))).toEqual(bytes)
  })

  it('keeps every theme token set at once', async () => {
    await Promise.all([
      writeVaultTheme(root, 'local', { dark: { primary: '#111111' } }),
      writeVaultTheme(root, 'local', { dark: { brand: '#222222' } }),
    ])
    expect(parseVaultTheme(await textOf(THEME_LOCAL_FILE))?.dark).toEqual({
      primary: '#111111',
      brand: '#222222',
    })
  })
})
