import { describe, expect, it } from 'vitest'
import {
  VAULT_SETTING_DEFAULTS,
  VAULT_SETTINGS,
  parseSettingsText,
  resolveAppSettings,
  seedSettings,
  seedSettingsText,
  writeSettingsText,
} from '../src/index'

const seeded = seedSettingsText(seedSettings('committed'), 'committed', [])
const seededLocal = seedSettingsText(seedSettings('local'), 'local', [])

describe('a seeded settings file', () => {
  it("names every setting a vault can answer in the vault's file, answered or not", () => {
    for (const setting of VAULT_SETTINGS.filter((s) => s.personal !== true)) {
      expect(seeded, setting.key).toContain(`${setting.key}:`)
      expect(seeded, setting.key).toContain(setting.label)
    }
  })

  it("leaves a personal setting out of the vault's file", () => {
    const personal = VAULT_SETTINGS.filter((s) => s.personal === true)
    expect(personal.map((s) => s.key)).toContain('newFilesStartLocal')
    const pinned = writeSettingsText({ newFilesStartLocal: true }, 'committed', [])
    for (const setting of personal) {
      expect(seeded, setting.key).not.toContain(`${setting.key}:`)
      expect(pinned, setting.key).not.toContain(`${setting.key}:`)
    }
  })

  it('lists in the local file only what this machine overrides', () => {
    const answered = Object.keys(seedSettings('local'))
    for (const setting of VAULT_SETTINGS) {
      if (answered.includes(setting.key)) expect(seededLocal).toContain(`${setting.key}:`)
      else expect(seededLocal, setting.key).not.toContain(`${setting.key}:`)
    }
  })

  it('says what a setting will accept, in the values a file uses', () => {
    expect(seeded).toContain('One of: true, false')
    expect(seededLocal).toContain('One of: system (Match my system)')
    expect(seeded).toContain('Any positive number of bytes')
  })

  it('comments out a setting the ritual does not ask, so no default is frozen', () => {
    expect(seeded).toContain('# maxCommittedFileBytes:')
    expect(seeded).not.toMatch(/^maxCommittedFileBytes:/m)
    expect(parseSettingsText(seeded).maxCommittedFileBytes).toBeUndefined()
    expect(parseSettingsText(seeded).editorFont).toBeUndefined()
  })

  it('resolves to exactly the defaults, like the file it replaces', () => {
    const resolved = resolveAppSettings(seeded, seededLocal)
    expect(resolved.warnings).toEqual([])
    expect(resolved.dailyNotes).toBe(true)
    expect(resolved.editorFont).toBe(VAULT_SETTING_DEFAULTS.editorFont)
  })

  it('is block YAML', () => {
    expect(seeded.startsWith('{')).toBe(false)
    expect(seeded).toMatch(/^hooks:\n {2}relink: true$/m)
  })
})

describe('writing to a settings file', () => {
  it('keeps the vocabulary, so a write cannot shrink the file', () => {
    const written = writeSettingsText(
      { ...seedSettings('committed'), dailyNotes: false },
      'committed',
      [],
    )
    expect(written).toContain('# maxCommittedFileBytes:')
    expect(written).toContain('dailyNotes: false')
  })

  it('persists the split-close confirmation preference in the local file', () => {
    const local = writeSettingsText({ confirmCloseSplitTabs: false }, 'local', [])
    expect(local).toContain('confirmCloseSplitTabs: false')
    expect(resolveAppSettings(seeded, local).confirmCloseSplitTabs).toBe(false)
  })

  it('turns an answer back into a comment when it is unset', () => {
    const answered = writeSettingsText({ autoUpdateSkills: true }, 'committed', [])
    expect(answered).toContain('autoUpdateSkills: true')
    expect(writeSettingsText({}, 'committed', [])).toContain('# autoUpdateSkills:')
  })

  it("holds the vault's value for a setting Settings writes locally", () => {
    expect(writeSettingsText({ editorFont: 'mono' }, 'committed', [])).toContain('editorFont: mono')
    expect(writeSettingsText({}, 'committed', [])).toContain('# editorFont:')
  })

  it('keeps a key no setting describes', () => {
    const written = writeSettingsText({ reminders: { seen: 3 }, colorScheme: 'dark' }, 'local', [])
    expect(parseSettingsText(written).reminders).toEqual({ seen: 3 })
  })

  it('does NOT keep a comment somebody wrote by hand', () => {
    const written = writeSettingsText(
      parseSettingsText('# my own note\ndailyNotes: true\n'),
      'committed',
      [],
    )
    expect(written).not.toContain('my own note')
  })
})

describe('the old JSON still reads', () => {
  it('parses, because YAML is a superset of it', () => {
    const json = '{"dailyNotes": false, "editorFont": "serif"}'
    expect(parseSettingsText(json)).toEqual({ dailyNotes: false, editorFont: 'serif' })
    expect(resolveAppSettings(json, null).editorFont).toBe('serif')
  })
})
