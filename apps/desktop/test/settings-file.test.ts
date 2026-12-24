import {
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  THEME_FILE,
  THEME_LOCAL_FILE,
  parseSettingsText,
  parseVaultTheme,
} from '@holi/shared'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureSeeded } from '../src/main/vault/seed/seed'
import { writeVaultSettings } from '../src/main/vault/settings'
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

describe('a settings file with nothing in it', () => {
  it.each(
    [...yamlWriters, ...themeWriters].flatMap((writer) => [
      { ...writer, state: 'missing', text: null },
      { ...writer, state: 'empty', text: '' },
      { ...writer, state: 'only comments', text: writer.file.endsWith('.css') ? '/* a */' : '# a' },
    ]),
  )('takes $name when $state', async ({ file, write, text }) => {
    if (text !== null) await writeFile(at(file), text)
    await write()
    const saved = await textOf(file)
    if (file.endsWith('.css')) expect(parseVaultTheme(saved)).not.toBeNull()
    else expect(Object.keys(parseSettingsText(saved))).toHaveLength(1)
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
