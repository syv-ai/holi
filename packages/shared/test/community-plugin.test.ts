import { describe, expect, it } from 'vitest'
import {
  isCommandName,
  isCommunityPluginId,
  opensPath,
  parsePluginManifest,
  parsePluginPin,
  parseReleaseTag,
  pluginManifestPath,
  releaseTag,
  pluginPinPath,
  servedFile,
} from '../src/community-plugin'

const prezzi = {
  id: 'prezzi',
  name: 'Prezzi',
  version: '0.1.0',
  opens: ['slides.md'],
  setup: ['sh', 'scripts/holi-setup.sh'],
  serve: ['node', 'bin/holi-serve.mjs', '{file}', '--port', '{port}'],
  ignore: ['slides-export.pdf', '.slidev/'],
}

const problems = (json: unknown): string[] => {
  const parsed = parsePluginManifest(json)
  return parsed.ok ? [] : parsed.problems
}

describe('parsePluginManifest', () => {
  it('reads a Prezzi-shaped manifest', () => {
    expect(parsePluginManifest(prezzi)).toEqual({ ok: true, value: prezzi })
  })

  it('needs serve to pass {port}', () => {
    expect(problems({ ...prezzi, serve: ['node', 'serve.mjs'] })).toEqual([
      'serve must pass {port}',
    ])
  })

  it('refuses a shell string as a command', () => {
    expect(problems({ ...prezzi, setup: ['pnpm install && pnpm build'] })).toHaveLength(1)
  })

  it('refuses a placeholder Holi does not fill in', () => {
    expect(problems({ ...prezzi, serve: ['x', '{port}', '{home}'] })).toHaveLength(1)
  })

  it('takes file names and extensions in opens, not globs', () => {
    expect(problems({ ...prezzi, opens: ['slides.md', '*.deck'] })).toEqual([])
    expect(problems({ ...prezzi, opens: ['**/slides.md'] })).toHaveLength(1)
    expect(problems({ ...prezzi, opens: [] })).toHaveLength(1)
    expect(
      problems({ ...prezzi, opens: [], folder: { suffix: '.deck', entry: 'slides.md' } }),
    ).toEqual([])
    expect(problems({ ...prezzi, folder: { suffix: 'deck', entry: 'a/b.md' } })).toHaveLength(2)
  })

  it('keeps a folder action only with a label and a plugin-relative template', () => {
    const create = { label: 'New presentation', template: 'templates/default.md' }
    const folder = { suffix: '.deck', entry: 'slides.md', create }
    const manifest = { ...prezzi, folder }
    expect(parsePluginManifest(manifest)).toEqual({ ok: true, value: manifest })
    for (const entry of ['.gitkeep', '.slides.md'])
      expect(problems({ ...manifest, folder: { ...folder, entry } })).not.toEqual([])
    for (const invalid of [
      { label: '', template: 'a' },
      { ...create, template: '../other' },
      { ...create, template: 'C:/other' },
      null,
    ]) {
      expect(problems({ ...manifest, folder: { ...folder, create: invalid } })).not.toEqual([])
    }
  })

  it('takes skills as folders inside the plugin', () => {
    expect(
      problems({ ...prezzi, skills: ['holi/skills/prezzi', '.agents/skills/slidev'] }),
    ).toEqual([])
    expect(problems({ ...prezzi, skills: ['../elsewhere'] })).toHaveLength(1)
    expect(problems({ ...prezzi, skills: ['/etc'] })).toHaveLength(1)
  })

  it('ships apps without a server, and needs a server only to open something', () => {
    const notes = { id: 'notes', name: 'Notes', version: '1.0.0', apps: ['apps/Notes.app'] }
    expect(problems(notes)).toEqual([])
    expect(problems({ ...notes, apps: ['apps/notes'] })).toHaveLength(1)
    expect(problems({ ...notes, apps: undefined })).toHaveLength(1)
    expect(problems({ ...prezzi, serve: undefined })).toHaveLength(1)
  })

  it('ships commands for the agent, by name, as files inside the plugin', () => {
    const dash = { id: 'dash', name: 'Dash', version: '0.1.0', bin: { dashctl: 'bin/dashctl' } }
    expect(parsePluginManifest(dash)).toEqual({ ok: true, value: { ...dash, opens: [] } })
    expect(problems({ ...dash, bin: {} })).toHaveLength(1)
    expect(problems({ ...dash, bin: { dashctl: '../dashctl' } })).toHaveLength(1)
    expect(problems({ ...dash, bin: { dashctl: '/usr/bin/env' } })).toHaveLength(1)
    expect(problems({ ...dash, bin: { 'Dash Ctl': 'bin/x' } })).toHaveLength(1)
    expect(problems({ ...dash, bin: { holi: 'bin/holi' } })).toEqual([
      "bin: holi is Holi's own command",
    ])
    expect(problems({ ...dash, bin: ['bin/dashctl'] })).toHaveLength(1)
  })

  it('takes one-line text whose characters do not show, so an installed plugin still reads', () => {
    for (const text of [
      '\u{1f468}\u200d\u{1f4bb}',
      '\u0645\u06cc\u200c\u0634\u0648\u062f',
      'a\u202eb',
    ]) {
      const check = { run: ['tool', 'version'], hint: text }
      expect(parsePluginManifest({ ...prezzi, check, agent: { allow: [text] } }).ok).toBe(true)
    }
  })

  it('reads a readiness check: an argv like setup, and a one-line hint', () => {
    const dash = { id: 'dash', name: 'Dash', version: '0.1.0', bin: { dashctl: 'bin/dashctl' } }
    const check = { run: ['dashctl', 'version'], hint: 'Switch it on in Dash' }
    expect(parsePluginManifest({ ...dash, check })).toEqual({
      ok: true,
      value: { ...dash, opens: [], check },
    })
    expect(problems({ ...dash, check: ['dashctl', 'version'] })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, run: ['dashctl version'] } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, run: ['x', '{home}'] } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, run: ['x', '{vault}'] } })).toEqual([])
    expect(problems({ ...dash, check: { ...check, run: ['x', '{file}'] } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, run: ['x', '--port', '{port}'] } })).toHaveLength(
      1,
    )
    expect(problems({ ...dash, check: { ...check, run: [] } })).toHaveLength(1)
    expect(problems({ ...dash, check: { run: check.run } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, hint: 'two\nlines' } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, hint: 'a\ttab' } })).toHaveLength(1)
    expect(problems({ ...dash, check: { ...check, hint: 'x'.repeat(201) } })).toHaveLength(1)
  })

  it('reads verbs for holi plugin: an argv like a check, and one line per verb', () => {
    const modelokale = { id: 'modelokale', name: 'Mødelokale', version: '0.2.0' }
    const cli = {
      run: ['node', 'bin/modelokale.mjs', '--vault', '{vault}'],
      verbs: { login: 'Sign in to the booking site', 'free-rooms': ' Rooms free in a window ' },
    }
    expect(parsePluginManifest({ ...modelokale, cli })).toEqual({
      ok: true,
      value: {
        ...modelokale,
        opens: [],
        cli: { run: cli.run, verbs: { ...cli.verbs, 'free-rooms': 'Rooms free in a window' } },
      },
    })
    expect(problems({ ...modelokale, cli: ['node', 'x'] })).toHaveLength(1)
    expect(problems({ ...modelokale, cli: { ...cli, run: ['node x.mjs'] } })).toHaveLength(1)
    expect(problems({ ...modelokale, cli: { ...cli, run: ['x', '{file}'] } })).toHaveLength(1)
    expect(problems({ ...modelokale, cli: { ...cli, verbs: {} } })).toHaveLength(1)
    expect(problems({ ...modelokale, cli: { run: cli.run } })).toHaveLength(1)
    for (const verb of ['--book', 'Book', 'book now', '2fa', 'a_b', '__proto__'])
      expect(
        problems({ ...modelokale, cli: { ...cli, verbs: { [verb]: 'x' } } }),
        verb,
      ).toHaveLength(1)
    for (const summary of ['', 'two\nlines', 'x'.repeat(201), 3])
      expect(problems({ ...modelokale, cli: { ...cli, verbs: { book: summary } } })).toHaveLength(1)
  })

  it('names a command without a path or shell meaning, and never holi', () => {
    for (const name of ['dashctl', 'gh2', 'my-tool', 'x.y_z'])
      expect(isCommandName(name)).toBe(true)
    for (const name of ['holi', 'a/b', '-x', 'Dash', 'a b', '$(x)', ''])
      expect(isCommandName(name)).toBe(false)
  })

  it('preserves a sidebar shortcut and rejects non-string shortcuts', () => {
    const plugin = {
      id: 'news',
      name: 'News',
      version: '1.0.0',
      sidebar: {
        label: 'News',
        serve: ['node', 'server.mjs', '{port}'],
        shortcut: '⇧⌘N',
      },
    }
    expect(parsePluginManifest(plugin)).toEqual({
      ok: true,
      value: { ...plugin, opens: [], sidebar: { ...plugin.sidebar, icon: 'plug' } },
    })
    expect(problems({ ...plugin, sidebar: { ...plugin.sidebar, shortcut: 42 } })).toContain(
      'sidebar.shortcut must be a string',
    )
  })

  it('accepts sidebar-only plugins and defaults their icon', () => {
    const plugin = {
      id: 'mailbox',
      name: 'Mailbox',
      version: '1.0.0',
      sidebar: { label: 'Mail', serve: ['node', 'server.mjs', '{vault}', '{port}'] },
    }
    expect(parsePluginManifest(plugin)).toEqual({
      ok: true,
      value: { ...plugin, opens: [], sidebar: { ...plugin.sidebar, icon: 'plug' } },
    })
    expect(
      problems({
        ...plugin,
        sidebar: { ...plugin.sidebar, serve: ['node', 'server.mjs', '{vault}'] },
      }),
    ).toContain('sidebar.serve must pass {port}')
    expect(problems({ ...plugin, sidebar: { ...plugin.sidebar, icon: 'external-url' } })).toContain(
      'sidebar.icon must be a supported bundled icon',
    )
  })

  it('preserves explicit background opt-ins and legacy omissions through manifests and pins', () => {
    const plugin = {
      id: 'mailbox',
      name: 'Mailbox',
      version: '1.0.0',
      opens: [],
      sidebar: { label: 'Mail', icon: 'plug', serve: ['node', 'server.mjs', '{port}'] },
    }
    for (const background of [true, false]) {
      const manifest = { ...plugin, sidebar: { ...plugin.sidebar, background } }
      expect(parsePluginManifest(manifest)).toEqual({ ok: true, value: manifest })
      const pin = { ...manifest, repo: 'owner/mailbox', path: '', commit: 'a'.repeat(40) }
      expect(parsePluginPin(JSON.parse(JSON.stringify(pin)))).toEqual({ ok: true, value: pin })
    }
    expect(parsePluginManifest(plugin)).toEqual({ ok: true, value: plugin })
    for (const background of [null, 'true', 1, [], {}])
      expect(
        parsePluginManifest({ ...plugin, sidebar: { ...plugin.sidebar, background } }).ok,
      ).toBe(false)
  })

  it('validates static agent delegation rules', () => {
    const plugin = {
      id: 'mailbox',
      name: 'Mailbox',
      version: '1.0.0',
      sidebar: { label: 'Mail', serve: ['node', 'server.mjs', '{port}'] },
      agent: { allow: ['Read', 'Edit(mail/**)'] },
    }
    expect(parsePluginManifest(plugin).ok).toBe(true)
    expect(problems({ ...plugin, agent: { allow: [3] } })).toContain(
      'agent.allow must be a list of one-line rules',
    )
  })

  it('needs semver and a kebab-case id', () => {
    expect(problems({ ...prezzi, version: 'v1' })).toHaveLength(1)
    expect(problems({ ...prezzi, id: 'Prezzi' })).toHaveLength(1)
  })
})

describe('several plugins in one repository', () => {
  it('finds a plugin at the root or in the folder named after it', () => {
    expect(pluginManifestPath('')).toBe('holi-plugin.json')
    expect(pluginManifestPath('notes')).toBe('notes/holi-plugin.json')
    expect(parsePluginManifest(prezzi, 'prezzi').ok).toBe(true)
    expect(parsePluginManifest(prezzi, 'notes')).toEqual({
      ok: false,
      problems: ['a plugin in the folder notes/ must have the id notes'],
    })
  })

  it('gives each plugin its own release tags, and reads them back', () => {
    expect(releaseTag('', '0.1.0')).toBe('v0.1.0')
    expect(releaseTag('notes', '0.2.0')).toBe('notes-v0.2.0')
    expect(parseReleaseTag('v1.0.0-rc.1')).toEqual({ path: '', version: '1.0.0-rc.1' })
    expect(parseReleaseTag('tasks-extra-v0.2.0')).toEqual({ path: 'tasks-extra', version: '0.2.0' })
    for (const junk of ['1.0.0', 'notes-1.0.0', 'Notes-v1.0.0', 'v1.0', 'release-candidate'])
      expect(parseReleaseTag(junk)).toBeNull()
  })
})

describe('parsePluginPin', () => {
  const commit = 'a'.repeat(40)

  it('is the manifest plus where it came from', () => {
    expect(parsePluginPin({ ...prezzi, repo: 'syv-ai/prezzi', path: '', commit })).toEqual({
      ok: true,
      value: { ...prezzi, repo: 'syv-ai/prezzi', path: '', commit },
    })
  })

  it('names the folder it came from, which is its id', () => {
    const pin = { ...prezzi, repo: 'syv-ai/holi-plugins', commit }
    expect(parsePluginPin({ ...pin, path: 'prezzi' }).ok).toBe(true)
    expect(parsePluginPin({ ...pin, path: 'notes' }).ok).toBe(false)
    expect(parsePluginPin(pin).ok).toBe(false)
  })

  it('needs a full commit and an owner/repo', () => {
    const at = { ...prezzi, path: '' }
    expect(parsePluginPin({ ...at, repo: 'syv-ai/prezzi', commit: 'abc123' }).ok).toBe(false)
    expect(parsePluginPin({ ...at, repo: 'https://github.com/syv-ai/prezzi', commit }).ok).toBe(
      false,
    )
  })

  it('lives under .holi/plugins', () => {
    expect(pluginPinPath('prezzi')).toBe('.holi/plugins/prezzi/manifest.json')
  })
})

describe('servedFile', () => {
  const deck = { opens: [], folder: { suffix: '.deck', entry: 'slides.md' } }
  it("serves a folder's entry, by the folder's name", () => {
    expect(servedFile(deck, 'prezzis/q4.deck')).toBe('prezzis/q4.deck/slides.md')
    expect(servedFile(deck, 'prezzis/.deck')).toBeNull()
    expect(servedFile(deck, 'prezzis/q4.deck/slides.md')).toBeNull()
  })
  it('serves a file it opens as itself', () => {
    expect(servedFile(prezzi, 'decks/slides.md')).toBe('decks/slides.md')
  })
})

describe('isCommunityPluginId', () => {
  it('refuses a first-party id', () => {
    expect(isCommunityPluginId('prezzi', ['pdf', 'agent'])).toBe(true)
    expect(isCommunityPluginId('pdf', ['pdf', 'agent'])).toBe(false)
  })
})

describe('opensPath', () => {
  it('matches by the file name, anywhere in the vault', () => {
    expect(opensPath(prezzi, 'decks/q4/slides.md')).toBe(true)
    expect(opensPath(prezzi, 'slides.md')).toBe(true)
    expect(opensPath(prezzi, 'decks/slides.md.bak')).toBe(false)
    expect(opensPath(prezzi, 'slides.md/notes.md')).toBe(false)
  })

  it('matches an extension, but not the bare extension as a name', () => {
    expect(opensPath({ opens: ['*.deck'] }, 'a/talk.deck')).toBe(true)
    expect(opensPath({ opens: ['*.deck'] }, 'a/.deck')).toBe(false)
  })
})
