import { describe, expect, it } from 'vitest'
import {
  EDITOR_FONTS,
  EDITOR_FONT_STACKS,
  RITUAL_SETTING_DESCRIPTORS,
  CORE_TRANSFORMS,
  vaultSettingDescriptors,
  VAULT_SETTINGS,
  VAULT_SETTING_DEFAULTS,
  VAULT_SETTING_DESCRIPTORS,
  parseSettingsPatch,
  resolveColorMode,
  resolveAppSettings,
  resolveVaultSettings,
  seedSettings,
  splitAnswersByTarget,
} from '../src/vault-settings'

/** The committed file, as JSON text. */
const committed = (value: unknown): string => JSON.stringify(value)

describe('VAULT_SETTING_DEFAULTS', () => {
  it('keeps daily notes when nothing says otherwise', () => {
    expect(VAULT_SETTING_DEFAULTS.dailyNotes).toBe(true)
  })

  it('follows the OS appearance until told otherwise', () => {
    expect(VAULT_SETTING_DEFAULTS.colorScheme).toBe('system')
  })

  it("turns core's transforms on", () => {
    expect(VAULT_SETTING_DEFAULTS.hooks).toEqual({
      relink: true,
      'normalize-md': true,
      'shrink-images': true,
      // On for relink's reason: it only ever rewrites a file it generated
      // and that says so on its first line.
      'memory-index': true,
    })
  })

  // The main process keeps its own DEFAULT_MAX_COMMITTED_FILE_BYTES in
  // `vault/large-files.ts`. Two constants that must agree and silently don't is
  // exactly the drift folding the readers into this resolver could introduce.
  it('caps a committed file at the same 10 MB main does', () => {
    expect(VAULT_SETTING_DEFAULTS.maxCommittedFileBytes).toBe(10 * 1024 * 1024)
  })

  it('names every transform the hooks block can carry', () => {
    expect(CORE_TRANSFORMS.map((t) => t.name).sort()).toEqual([
      'memory-index',
      'normalize-md',
      'relink',
      'shrink-images',
    ])
  })
})

describe('resolved setting answers', () => {
  it('accepts reset patches without accepting invalid replacements', () => {
    expect(
      parseSettingsPatch(
        '{"dailyNotes":null,"hooks":{"relink":null},"editorFont":"bad"}',
        CORE_TRANSFORMS,
      ),
    ).toEqual({
      patch: { dailyNotes: null, hooks: { relink: null } },
      warnings: ['refused "editorFont": "bad"'],
    })
  })
  it('reports the default when an invalid local answer masks a valid vault value', () => {
    const settings = resolveVaultSettings(
      {
        app: 'dailyNotes: false',
        appLocal: 'dailyNotes: invalid',
        plugins: null,
        pluginsLocal: null,
      },
      [],
    )
    expect(settings.dailyNotes).toBe(true)
    expect(settings.appSettingsLayers?.sources.dailyNotes).toBe('default')
    expect(settings.appSettingsLayers?.local.dailyNotes).toBeUndefined()
    expect(settings.appSettingsLayers?.present.local.dailyNotes).toBe(true)
  })
  it('exposes validated answers from both layers and effective sources', () => {
    const result = resolveVaultSettings(
      {
        app: committed({ dailyNotes: false, editorFont: 'invalid' }),
        appLocal: committed({ dailyNotes: true }),
        plugins: null,
        pluginsLocal: null,
      },
      [],
    )
    expect(result.dailyNotes).toBe(true)
    expect(result.appSettingsLayers?.committed).toEqual({ dailyNotes: false })
    expect(result.appSettingsLayers?.local).toEqual({ dailyNotes: true })
    expect(result.appSettingsLayers?.sources.dailyNotes).toBe('local')
    expect(result.appSettingsLayers?.sources.editorFont).toBe('default')
    expect(result.appSettingsLayers?.committed.editorFont).toBeUndefined()
  })
})

describe('resolveAppSettings — absent and empty files', () => {
  it('resolves to the defaults when neither file exists', () => {
    const s = resolveAppSettings(null, null)
    expect(s.dailyNotes).toBe(true)
    expect(s.colorScheme).toBe('system')
    expect(s.hooks).toEqual(VAULT_SETTING_DEFAULTS.hooks)
    expect(s.maxCommittedFileBytes).toBe(VAULT_SETTING_DEFAULTS.maxCommittedFileBytes)
    expect(s.warnings).toEqual([])
  })

  it('treats an empty file as an absent one', () => {
    expect(resolveAppSettings('', '   ').warnings).toEqual([])
    expect(resolveAppSettings('', '   ').editorFont).toBe(VAULT_SETTING_DEFAULTS.editorFont)
  })

  it('never returns the shared defaults object itself', () => {
    // A caller mutating what it got back must not rewrite every later resolve.
    const a = resolveAppSettings(null, null)
    const b = resolveAppSettings(null, null)
    expect(a.hooks).not.toBe(b.hooks)
    expect(a.hooks).not.toBe(VAULT_SETTING_DEFAULTS.hooks)
  })
})

describe('resolveAppSettings — the committed file', () => {
  it('reads every setting from the committed file', () => {
    const s = resolveAppSettings(
      committed({
        editorFont: 'serif',
        dailyNotes: false,
        colorScheme: 'light',
        hooks: { 'archive-done': true },
        maxCommittedFileBytes: 2048,
      }),
      null,
    )
    expect(s.editorFont).toBe('serif')
    expect(s.dailyNotes).toBe(false)
    expect(s.colorScheme).toBe('light')
    expect(s.hooks['archive-done']).toBe(true)
    expect(s.maxCommittedFileBytes).toBe(2048)
    expect(s.warnings).toEqual([])
  })

  it('ignores unknown top-level keys silently', () => {
    // `settings.local.json` legitimately carries siblings this resolver knows
    // nothing about — `reminders` is written there by the delivery watermark
    // (main/reminders/delivered-log.ts). Warning about them would fire on every
    // launch of every vault that has ever fired a reminder.
    const s = resolveAppSettings(null, committed({ reminders: { 'a.md': '2026-08-22T09:00' } }))
    expect(s.warnings).toEqual([])
    expect(s).not.toHaveProperty('reminders')
  })
})

describe('resolveAppSettings — the local override', () => {
  it('overrides per key, inheriting the rest of the committed file', () => {
    const s = resolveAppSettings(
      committed({ editorFont: 'serif', dailyNotes: false, colorScheme: 'light' }),
      committed({ colorScheme: 'dark' }),
    )
    expect(s.colorScheme).toBe('dark')
    // Inherited, not wiped out by a one-key local file.
    expect(s.editorFont).toBe('serif')
    expect(s.dailyNotes).toBe(false)
  })

  it('merges hooks per transform rather than replacing the block', () => {
    // A local file naming one transform must not silently disable the others.
    const s = resolveAppSettings(
      committed({
        hooks: {
          relink: true,
          'archive-done': true,
          'normalize-md': true,
          'memory-index': true,
        },
      }),
      committed({ hooks: { 'archive-done': false } }),
    )
    expect(s.hooks).toEqual({
      relink: true,
      'archive-done': false,
      'normalize-md': true,
      'shrink-images': true,
      'memory-index': true,
    })
  })

  it('lets local win over committed, not the other way round', () => {
    const s = resolveAppSettings(
      committed({ editorFont: 'serif' }),
      committed({ editorFont: 'mono' }),
    )
    expect(s.editorFont).toBe('mono')
  })
})

describe('resolveAppSettings — malformed input never throws', () => {
  it('ignores a corrupt file and still applies the other one', () => {
    const s = resolveAppSettings('{ not json', committed({ colorScheme: 'light' }))
    expect(s.colorScheme).toBe('light')
    // The corrupt committed file contributes nothing, not an exception.
    expect(s.dailyNotes).toBe(true)
  })

  it('ignores a corrupt local file and keeps the committed one', () => {
    const s = resolveAppSettings(committed({ dailyNotes: false }), '}}}')
    expect(s.dailyNotes).toBe(false)
  })

  it.each([['"a string"'], ['[1,2,3]'], ['null'], ['42'], ['true']])(
    'treats a non-object top level (%s) as no settings',
    (json) => {
      const s = resolveAppSettings(json, null)
      expect(s.editorFont).toBe(VAULT_SETTING_DEFAULTS.editorFont)
      expect(s.dailyNotes).toBe(true)
    },
  )

  it.each([
    ['a non-boolean dailyNotes', { dailyNotes: 'yes' }],
    ['a zero file cap', { maxCommittedFileBytes: 0 }],
    ['a negative file cap', { maxCommittedFileBytes: -1 }],
    ['a non-numeric file cap', { maxCommittedFileBytes: '10mb' }],
    ['an infinite file cap', { maxCommittedFileBytes: Number.POSITIVE_INFINITY }],
    ['an unknown colour scheme', { colorScheme: 'sepia' }],
    ['an unknown editor font', { editorFont: 'comic' }],
    ['an editor font given as a CSS stack', { editorFont: 'Georgia, serif' }],
    ['a non-object hooks block', { hooks: 'all' }],
    ['a non-boolean transform value', { hooks: { relink: 'on' } }],
  ])('falls back to the default for %s, and says so', (_label, value) => {
    const s = resolveAppSettings(committed(value), null)
    expect(s.warnings.length).toBeGreaterThan(0)
    expect(s.dailyNotes).toBe(true)
    expect(s.colorScheme).toBe('system')
    expect(s.editorFont).toBe(VAULT_SETTING_DEFAULTS.editorFont)
    expect(s.maxCommittedFileBytes).toBe(VAULT_SETTING_DEFAULTS.maxCommittedFileBytes)
    expect(s.hooks.relink).toBe(true)
  })

  it('keeps a transform name this build does not have, for the plugin that does', () => {
    const s = resolveAppSettings(committed({ hooks: { 'rm-rf': true } }), null)
    expect(s.hooks).toEqual({ ...VAULT_SETTING_DEFAULTS.hooks, 'rm-rf': true })
    expect(s.warnings).toEqual([])
  })

  it('drops a hooks key that cannot name a transform', () => {
    const s = resolveAppSettings(committed({ hooks: { 'Not A Name': true } }), null)
    expect(s.hooks).toEqual(VAULT_SETTING_DEFAULTS.hooks)
    expect(s.warnings.length).toBeGreaterThan(0)
  })
})

describe('VAULT_SETTING_DESCRIPTORS', () => {
  // The list is what the onboarding act renders AND what the seed writes. Both
  // read it, so a row that is wrong here is wrong in two places at once.

  it('describes a setting the resolver actually answers', () => {
    for (const d of VAULT_SETTING_DESCRIPTORS) {
      expect(VAULT_SETTING_DEFAULTS).toHaveProperty(d.key)
    }
  })

  it('takes its default from the resolver rather than restating it', () => {
    for (const d of VAULT_SETTING_DESCRIPTORS) {
      expect(d.default).toEqual(VAULT_SETTING_DEFAULTS[d.key])
    }
  })

  it('tells the user where every setting lives afterwards', () => {
    // Carried as data so a row structurally cannot ship without one — a step
    // that changes something and does not say where to change it later is a
    // dead end for the person who wants to change their mind.
    for (const d of VAULT_SETTING_DESCRIPTORS) {
      expect(d.whereToChange.length).toBeGreaterThan(0)
      expect(d.label.length).toBeGreaterThan(0)
      expect(d.explanation.length).toBeGreaterThan(0)
    }
  })

  it('writes each row to exactly one of the two files', () => {
    for (const d of VAULT_SETTING_DESCRIPTORS) {
      expect(['committed', 'local']).toContain(d.target)
    }
  })

  it('writes to the vault only what changes its content or sync, everything personal locally', () => {
    // Personal by default: a teammate's committed choice flipping your app to
    // light mode, taking your Space key or changing your editor is exactly the
    // failure the `.local` layer exists to prevent. The vault may still commit
    // a default by hand.
    const committed = {
      agentInbox: false,
      agentHistory: false,
      agentMemory: false,
      dailyNotes: true,
      hooks: { 'memory-index': false },
      maxCommittedFileBytes: 10 * 1024 * 1024,
      autoUpdateSkills: VAULT_SETTING_DEFAULTS.autoUpdateSkills,
      plugins: { tasks: true },
    }
    const local = {
      colorScheme: 'dark',
      windowGlass: VAULT_SETTING_DEFAULTS.windowGlass,
      gridArcade: false,
      foldSidebarForApps: false,
      confirmCloseSplitTabs: true,
      editorFont: VAULT_SETTING_DEFAULTS.editorFont,
      propertiesLayout: VAULT_SETTING_DEFAULTS.propertiesLayout,
      tableStyle: VAULT_SETTING_DEFAULTS.tableStyle,
      spaceAsksAgent: false,
      agentProvider: 'claude',
    }
    expect(splitAnswersByTarget({ ...committed, ...local })).toEqual({ committed, local })
  })

  it('names no key twice', () => {
    const keys = VAULT_SETTING_DESCRIPTORS.map((d) => d.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives the file-size cap a row without seeding it', () => {
    // The distinction the row rests on: a pane is one person choosing for one
    // vault, where the SEED would freeze a number into every vault and make
    // raising the default later reach none of them.
    const cap = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === 'maxCommittedFileBytes')!
    expect(cap).toBeDefined()
    expect(cap.askedAtBirth).toBe(false)
    expect(RITUAL_SETTING_DESCRIPTORS.map((d) => d.key)).not.toContain('maxCommittedFileBytes')
    expect(seedSettings('committed')).not.toHaveProperty('maxCommittedFileBytes')
  })

  it('offers the cap in bytes, with the current default among the options', () => {
    // A choice whose options exclude the value in force renders as nothing
    // selected, which reads as a broken row.
    const cap = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === 'maxCommittedFileBytes')!
    const values = cap.control.kind === 'choice' ? cap.control.options.map((o) => o.value) : []
    expect(values).toEqual([5 * 1024 * 1024, 10 * 1024 * 1024, 25 * 1024 * 1024, 100 * 1024 * 1024])
    expect(values).toContain(VAULT_SETTING_DEFAULTS.maxCommittedFileBytes)
  })

  it('offers every colour scheme the resolver accepts', () => {
    const scheme = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === 'colorScheme')!
    const values =
      scheme.control.kind === 'choice' ? scheme.control.options.map((o) => o.value) : []
    expect(values).toEqual(['system', 'light', 'dark'])
  })

  it('groups the commit transforms under one heading, naming every one', () => {
    const hooks = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === 'hooks')!
    expect(hooks.control.kind).toBe('group')
    const named = hooks.control.kind === 'group' ? hooks.control.toggles.map((t) => t.key) : []
    expect(named).toEqual(CORE_TRANSFORMS.map((t) => t.name))
  })

  it("adds the known plugins' transforms to the group", () => {
    const extra = { name: 'stamp', label: 'Stamp', explanation: "A plugin's.", default: true }
    const hooks = vaultSettingDescriptors([...CORE_TRANSFORMS, extra]).find(
      (d) => d.key === 'hooks',
    )!
    const named = hooks.control.kind === 'group' ? hooks.control.toggles.map((t) => t.key) : []
    expect(named.at(-1)).toBe('stamp')
    expect((hooks.default as Record<string, boolean>).stamp).toBe(true)
  })
})

describe('seedSettings', () => {
  it('writes the committed rows into the vault’s settings file', () => {
    const seeded = seedSettings('committed')
    expect(Object.keys(seeded).sort()).toEqual(['dailyNotes', 'hooks'])
  })

  it('still declares every transform the hooks expect', () => {
    // The seed used to be a hand-written literal. If a descriptor drops a
    // transform, the seed silently stops declaring it and the vault inherits a
    // default it never stated.
    expect(seedSettings('committed').hooks).toEqual({
      relink: true,
      'normalize-md': true,
      'shrink-images': true,
      'memory-index': true,
    })
  })

  it('writes appearance to the machine-local file, alone', () => {
    expect(seedSettings('local')).toEqual({ colorScheme: 'system' })
  })

  it('seeds nothing the onboarding step does not ask about', () => {
    // `maxCommittedFileBytes` has no descriptor on purpose: freezing it into
    // every vault would mean raising the default later never reaches the vaults
    // that already exist.
    expect(seedSettings('committed')).not.toHaveProperty('maxCommittedFileBytes')
  })

  it('round-trips through the resolver to exactly the defaults', () => {
    // The strongest statement the seed can make: a freshly seeded vault behaves
    // identically to one with no settings files at all.
    const resolved = resolveAppSettings(
      JSON.stringify(seedSettings('committed')),
      JSON.stringify(seedSettings('local')),
    )
    expect(resolved.warnings).toEqual([])
    expect(resolved.dailyNotes).toBe(VAULT_SETTING_DEFAULTS.dailyNotes)
    expect(resolved.colorScheme).toBe(VAULT_SETTING_DEFAULTS.colorScheme)
    expect(resolved.hooks).toEqual(VAULT_SETTING_DEFAULTS.hooks)
  })
})

describe('parseSettingsPatch — the write-side trust boundary', () => {
  // A read RESOLVES: every key answered, defaults filled in. A write must not
  // do that — writing a full object would stamp defaults over keys the user
  // never touched. So a patch carries only what was actually answered.

  it('keeps the keys it was given and invents none', () => {
    const { patch } = parseSettingsPatch(JSON.stringify({ dailyNotes: false }), CORE_TRANSFORMS)
    expect(patch).toEqual({ dailyNotes: false })
  })

  it('accepts Pi as a machine-local agent provider and reads it back', () => {
    const { patch, warnings } = parseSettingsPatch('{"agentProvider":"pi"}', CORE_TRANSFORMS)
    expect(warnings).toEqual([])
    expect(patch).toEqual({ agentProvider: 'pi' })
    expect(resolveAppSettings(null, committed(patch))).toMatchObject({
      agentProvider: 'pi',
      warnings: [],
    })
  })

  it.each([
    ['a non-boolean dailyNotes', { dailyNotes: 'yes' }],
    ['an unknown colour scheme', { colorScheme: 'sepia' }],
    ['a non-object hooks block', { hooks: 'all' }],
    ['a file cap of zero', { maxCommittedFileBytes: 0 }],
  ])('drops %s rather than writing it, and says so', (_label, value) => {
    const { patch, warnings } = parseSettingsPatch(JSON.stringify(value), CORE_TRANSFORMS)
    expect(patch).toEqual({})
    expect(warnings.length).toBeGreaterThan(0)
  })

  it('drops keys it does not own', () => {
    // Asymmetric with the read on purpose. A read TOLERATES siblings it does
    // not own — `reminders` lives in the local file and must survive. A write
    // must not be able to CREATE one: that would make this procedure a way for
    // the renderer to put arbitrary JSON into a committed, synced file.
    const { patch } = parseSettingsPatch(
      JSON.stringify({ dailyNotes: true, reminders: { 'a.md': 'x' }, nonsense: 1 }),
      CORE_TRANSFORMS,
    )
    expect(patch).toEqual({ dailyNotes: true })
  })

  it('keeps only the transforms it knows, and only boolean answers', () => {
    const { patch } = parseSettingsPatch(
      JSON.stringify({ hooks: { relink: false, 'rm-rf': true, 'normalize-md': 'yes' } }),
      CORE_TRANSFORMS,
    )
    expect(patch.hooks).toEqual({ relink: false })
  })

  it('drops a hooks block that survives nothing', () => {
    const { patch } = parseSettingsPatch(
      JSON.stringify({ hooks: { 'rm-rf': true } }),
      CORE_TRANSFORMS,
    )
    expect(patch).toEqual({})
  })

  it.each([[null], ['{ not json'], ['[]'], ['"a string"'], ['42']])(
    'treats unusable input (%s) as an empty patch',
    (json) => {
      expect(parseSettingsPatch(json, CORE_TRANSFORMS).patch).toEqual({})
    },
  )

  it('accepts everything the seed writes', () => {
    // The step sends back what the descriptors offered, so a patch of the
    // defaults must survive the boundary intact or the step cannot save.
    expect(
      parseSettingsPatch(JSON.stringify(seedSettings('committed')), CORE_TRANSFORMS).patch,
    ).toEqual(seedSettings('committed'))
    expect(
      parseSettingsPatch(JSON.stringify(seedSettings('local')), CORE_TRANSFORMS).patch,
    ).toEqual(seedSettings('local'))
  })
})

describe('splitAnswersByTarget', () => {
  it('sends each answer to the file its descriptor names', () => {
    const { committed, local } = splitAnswersByTarget({
      dailyNotes: false,
      hooks: { relink: false },
      colorScheme: 'dark',
    })
    expect(committed).toEqual({
      dailyNotes: false,
      hooks: { relink: false },
    })
    expect(local).toEqual({ colorScheme: 'dark' })
  })

  it('carries only the keys it was actually given', () => {
    const { committed, local } = splitAnswersByTarget({ dailyNotes: false })
    expect(committed).toEqual({ dailyNotes: false })
    expect(local).toEqual({})
  })

  it('drops an answer no descriptor claims', () => {
    // The step can only answer what it asked. Anything else reaching the write
    // would be a key the user was never shown.
    const { committed, local } = splitAnswersByTarget({ nonsense: 1, reminders: {} })
    expect(committed).toEqual({})
    expect(local).toEqual({})
  })

  it('splits by the descriptors, not by a list written out here', () => {
    // The extensibility claim, checked rather than hoped for: every descriptor
    // reaches one of the two buckets, whatever the list grows to.
    const answers = Object.fromEntries(VAULT_SETTING_DESCRIPTORS.map((d) => [d.key, d.default]))
    const { committed, local } = splitAnswersByTarget(answers)
    expect(Object.keys(committed).length + Object.keys(local).length).toBe(
      VAULT_SETTING_DESCRIPTORS.length,
    )
  })

  it('produces exactly what the seed wrote, when nothing was changed', () => {
    // Clicking straight through must be a no-op, not a second opinion. The
    // RITUAL's list: a setting the ritual never asked about is not an answer it
    // could have changed, and the seed does not write one.
    const answers = Object.fromEntries(RITUAL_SETTING_DESCRIPTORS.map((d) => [d.key, d.default]))
    const { committed, local } = splitAnswersByTarget(answers)
    expect(committed).toEqual(seedSettings('committed'))
    expect(local).toEqual(seedSettings('local'))
  })
})

describe('resolveColorMode', () => {
  it.each([
    ['dark', true, 'dark'],
    ['dark', false, 'dark'],
    ['light', true, 'light'],
    ['light', false, 'light'],
  ] as const)('%s ignores the OS and stays %s', (scheme, systemDark, expected) => {
    expect(resolveColorMode(scheme, systemDark)).toBe(expected)
  })

  it('follows the OS when the vault says system', () => {
    // Not a third look: a deferral, and the OS answer changes while the app runs.
    expect(resolveColorMode('system', true)).toBe('dark')
    expect(resolveColorMode('system', false)).toBe('light')
  })
})

describe('editorFont', () => {
  it.each(EDITOR_FONTS)('takes %s from the committed file', (font) => {
    expect(resolveAppSettings(committed({ editorFont: font }), null).editorFont).toBe(font)
  })

  it('lets the local file disagree with the vault, per key', () => {
    const s = resolveAppSettings(
      committed({ editorFont: 'serif', colorScheme: 'light' }),
      committed({ editorFont: 'mono' }),
    )
    expect(s.editorFont).toBe('mono')
    // The key it stayed quiet about is still the vault's.
    expect(s.colorScheme).toBe('light')
  })

  /**
   * The reason the value is a name and not a font-family string: the committed
   * file is written by whoever wrote the vault, so anything that is not one of
   * three known words must not reach the renderer.
   */
  it('refuses a CSS string from a collaborator, and says so', () => {
    const s = resolveAppSettings(committed({ editorFont: "'X'; background: url(y)" }), null)
    expect(s.editorFont).toBe(VAULT_SETTING_DEFAULTS.editorFont)
    expect(s.warnings.join(' ')).toContain('editorFont')
  })

  it('resolves every name to a stack, and ends each one in a generic', () => {
    for (const font of EDITOR_FONTS) {
      const stack = EDITOR_FONT_STACKS[font]
      expect(stack).toBeTruthy()
      expect(stack.split(',').at(-1)?.trim()).toMatch(/^(monospace|sans-serif|serif)$/)
    }
  })

  /** No onboarding row, so a new vault is born without the key and inherits the
   *  default — which is what makes adding the setting invisible to a vault that
   *  never asked for it. */
  it('is not seeded into either file', () => {
    expect(seedSettings('committed')).not.toHaveProperty('editorFont')
    expect(seedSettings('local')).not.toHaveProperty('editorFont')
  })
})

describe('the schema is the only declaration', () => {
  // The whole point of collapsing four hand-written lists into one. Before this,
  // the reader and the writer were separate passes per key that had already
  // drifted into wording the same refusal two different ways — so a value the
  // file could hold and the pane could not write was one edit away at any time.

  it('accepts every value it offers, on both the read and the write', () => {
    for (const setting of VAULT_SETTINGS) {
      if (
        setting.type.kind === 'boolean' ||
        setting.type.kind === 'flags' ||
        setting.type.kind === 'view'
      )
        continue
      for (const option of setting.type.options) {
        const file = committed({ [setting.key]: option.value })

        const write = parseSettingsPatch(file, CORE_TRANSFORMS)
        expect(write.warnings, `${setting.key} = ${JSON.stringify(option.value)}`).toEqual([])
        expect(write.patch[setting.key]).toEqual(option.value)

        const read = resolveAppSettings(file, null)
        expect(read.warnings, `${setting.key} = ${JSON.stringify(option.value)}`).toEqual([])
        expect(read[setting.key as keyof typeof read]).toEqual(option.value)
      }
    }
  })

  it('refuses on write whatever it drops on read', () => {
    // Values chosen to be wrong for every kind at once, so this stays true of a
    // setting added later without the test naming it.
    for (const bad of [null, [], 'nonsense', 42.5, { kind: 'nowhere' }]) {
      for (const setting of VAULT_SETTINGS) {
        const file = committed({ [setting.key]: bad })
        const dropped = resolveAppSettings(file, null).warnings.length > 0
        const refused = parseSettingsPatch(file, CORE_TRANSFORMS).warnings.length > 0
        expect(refused, `${setting.key} = ${JSON.stringify(bad)}`).toBe(
          bad === null ? false : dropped,
        )
      }
    }
  })

  it('gives every setting a row, and every row the control its type implies', () => {
    expect(VAULT_SETTING_DESCRIPTORS.map((d) => d.key)).toEqual([
      ...VAULT_SETTINGS.map((s) => s.key),
      'plugins',
    ])
    for (const setting of VAULT_SETTINGS) {
      const control = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === setting.key)!.control
      if (setting.type.kind === 'boolean') expect(control.kind).toBe('toggle')
      else if (setting.type.kind === 'flags') expect(control.kind).toBe('group')
      else if (setting.type.kind === 'view') expect(control.kind).toBe('view')
      else expect(control.kind).toBe('choice')
    }
  })

  it('defaults split-tab close confirmation on and lets the local file turn it off', () => {
    expect(VAULT_SETTING_DEFAULTS.confirmCloseSplitTabs).toBe(true)
    expect(resolveAppSettings(null, null).confirmCloseSplitTabs).toBe(true)
    expect(
      resolveAppSettings(null, committed({ confirmCloseSplitTabs: false })).confirmCloseSplitTabs,
    ).toBe(false)
    expect(
      parseSettingsPatch(committed({ confirmCloseSplitTabs: false }), CORE_TRANSFORMS).patch,
    ).toEqual({ confirmCloseSplitTabs: false })
  })

  it('defaults are the schema’s defaults, not a second list', () => {
    for (const setting of VAULT_SETTINGS) {
      expect(VAULT_SETTING_DEFAULTS[setting.key as keyof typeof VAULT_SETTING_DEFAULTS]).toEqual(
        setting.default,
      )
    }
  })

  it('hands out a default nobody can mutate for the next reader', () => {
    // The defaults object is frozen and shared; `hooks` is an
    // object, so a caller that edited what it was handed would change every
    // later read of a vault that says nothing.
    const first = resolveAppSettings(null, null)
    ;(first.hooks as Record<string, boolean>).relink = false
    expect(resolveAppSettings(null, null).hooks.relink).toBe(true)
  })
})

describe('optional agent features', () => {
  it('resolves independent vault switches with local overrides and validates patches', () => {
    const committed = JSON.stringify({ agentInbox: false, agentHistory: false, agentMemory: false })
    const settings = resolveAppSettings(committed, 'agentMemory: true\n')
    expect(settings).toMatchObject({
      agentInbox: false,
      agentHistory: false,
      agentMemory: true,
      warnings: [],
    })
    expect(parseSettingsPatch(committed, [])).toEqual({
      patch: { agentInbox: false, agentHistory: false, agentMemory: false },
      warnings: [],
    })
    const invalid = resolveAppSettings('agentInbox: never\nagentHistory: false\n', null)
    expect(invalid.agentInbox).toBe(true)
    expect(invalid.agentHistory).toBe(false)
    expect(invalid.warnings).toHaveLength(1)
  })
})

describe('a view setting keeps its files apart', () => {
  it('answers the vault and this machine separately, and drops what is not a key', () => {
    const read = resolveAppSettings(
      committed({ frontPage: 'Notes/Plan.md' }),
      committed({ frontPage: 'holi:daily' }),
    )
    expect(read.frontPage).toEqual({ vault: 'Notes/Plan.md', user: 'holi:daily' })
    const broken = resolveAppSettings(committed({ frontPage: 7 }), null)
    expect(broken.frontPage).toEqual({ vault: null, user: null })
    expect(broken.warnings).toHaveLength(1)
  })

  it('takes null in a write as unsetting the key', () => {
    const { patch, warnings } = parseSettingsPatch(committed({ frontPage: null }), CORE_TRANSFORMS)
    expect(warnings).toEqual([])
    expect(patch).toEqual({ frontPage: null })
  })
})
