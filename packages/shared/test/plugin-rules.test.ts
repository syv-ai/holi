import { describe, expect, it } from 'vitest'
import { everyFolderWrite, pluginRunDeny, readPluginAllowList } from '../src/plugin-rules'
import { runRuleError } from '../src/run-rules'

const taken = (rule: string, provider = 'claude'): boolean =>
  readPluginAllowList([rule], provider).ok

function expectTaken(rules: readonly string[], provider?: string): void {
  for (const rule of rules) expect(taken(rule, provider), rule).toBe(true)
}

function expectRefused(rules: readonly string[], provider?: string): void {
  for (const rule of rules) expect(taken(rule, provider), rule).toBe(false)
}

describe('readPluginAllowList', () => {
  it('takes one file type in every folder, which a vault’s own rules may not name', () => {
    const rules = ['Edit(**/*.meeting)', 'Edit(*.meeting)', 'Edit(**/*.Deck2)']
    expectTaken(rules)
    for (const rule of rules) expect(runRuleError(rule), rule).not.toBeNull()
  })

  it('keeps the folder-first rules for everything else', () => {
    expectTaken(['Read', 'Edit(digests/**)', 'Edit(digests/**/*.md)', 'Edit(/Digest.md)'])
    expectRefused(['Edit', 'Edit(**)', 'Edit(.claude/**)', 'Edit(AGENTS.md)', 'Read,Edit', 'Bash'])
  })

  it('refuses what is not exactly one type of letters and digits', () => {
    expectRefused([
      'Edit(**/*.*)',
      'Edit(*.*)',
      'Edit(**/*.)',
      'Edit(**/*.m*)',
      'Edit(**/*.meet?ng)',
      'Edit(**/*.[am]eeting)',
      'Edit(**/*.{meeting,deck})',
      'Edit(**/*.meeting.json)',
      'Edit(**/*.local.meeting)',
      'Edit(**/*.meeting, .claude/**)',
      'Edit( **/*.meeting )',
      'Edit(**/.meeting)',
      'Edit(**/*meeting)',
      'Edit(/*.meeting)',
      'Edit(./*.meeting)',
      'Edit(/**/*.meeting)',
      'Edit(**/**/*.meeting)',
      'Edit(**/*.meeting/**)',
      'Edit(!*.meeting)',
      'Edit(~/*.meeting)',
      'Edit(//*.meeting)',
    ])
  })

  it('refuses types that hold notes, instructions, settings or programs, in any letter case', () => {
    expectRefused(
      ['md', 'MD', 'mdx', 'txt', 'json', 'yaml', 'toml', 'js', 'mjs', 'sh', 'html', 'app', 'env']
        .concat(['yml', 'ini', 'cfg', 'conf', 'config', 'properties', 'plist', 'lock', 'jsonc'])
        .concat(['ksh', 'url', 'gradle', 'vue', 'docm', 'skill', 'pem', 'service', 'ipynb'])
        .concat(['git', 'claude', 'holi', 'secrets', 'local'])
        .map((type) => `Edit(**/*.${type})`),
    )
  })

  it('refuses a partial name in every folder', () => {
    expectRefused([
      'Edit(**/a*.md)',
      'Edit(**/a*.*)',
      'Edit(**/s*.sh)',
      'Edit(**/task.*.md)',
      'Edit(**/a*.meeting)',
      'Edit(**/journal.m?)',
      'Edit(**/[a-z]x.meeting)',
      'Edit(/**/a*.meeting)',
      'Edit(./**/a*.meeting)',
    ])
  })

  it('takes one whole file name in every folder, unless agents or one machine own it', () => {
    expectTaken(['Edit(**/journal.md)', 'Edit(/**/journal.md)'])
    expectRefused(['Edit(**/AGENTS.md)', 'Edit(**/claude.md)', 'Edit(**/CLAUDE.local.md)'])
    expectRefused(['Edit(**/.env)', 'Edit(**/.mcp.json)', 'Edit(**/notes.local.md)'])
  })

  it('refuses a rule for every folder on a tool whose path no agent reads', () => {
    expectRefused(['Write(**/journal.md)'])
    expectRefused(['Write(**/*.meeting)', 'MultiEdit(*.meeting)', 'NotebookEdit(**/*.meeting)'])
  })

  it('refuses a local file named in every folder', () => {
    expectRefused(['Edit(**/notes.local.meeting)'])
    expectTaken(['Edit(**/notes.meeting)'])
  })

  it('refuses plugin-declared shell rules on Codex', () => {
    expectRefused(['Bash(git log:*)', 'Bash(holi status:*)'], 'codex')
    expectTaken(['Bash(git log:*)', 'Bash(holi status:*)'])
  })

  it('refuses for each agent the rules it cannot start a run with', () => {
    expectRefused(['Edit(**/*.meeting)', 'Edit(/Digest.md)', 'Bash(git log:*)'], 'codex')
    expectRefused(['Edit(**/journal.md)', 'Edit(Tracker.app/data/**)'], 'codex')
    expectTaken(['Read', 'Edit(digests/**)'], 'codex')
    expectRefused(['Edit(fo{o,oo}/**)', 'Edit(foo[ab]/**)', 'Edit(foo?/**)'], 'codex')
    expectRefused(['Edit(**/*.meeting)', 'Edit(**/journal.md)'], 'pi')
    expectTaken(['Read', 'Edit(digests/**)', 'Bash(git log:*)'], 'pi')
  })
})

describe('everyFolderWrite', () => {
  it('names what a rule reaches in every folder, and nothing for a folder rule', () => {
    expect(everyFolderWrite('Edit(**/*.meeting)')).toEqual({ target: '*.meeting', type: 'meeting' })
    expect(everyFolderWrite('Edit(*.deck)')).toEqual({ target: '*.deck', type: 'deck' })
    expect(everyFolderWrite('Edit(/**/a.deck)')).toEqual({ target: 'a.deck', type: null })
    for (const rule of ['Read(*.deck)', 'Edit(notes/*.deck)', 'Edit(/a.deck)', 'Bash(*)']) {
      expect(everyFolderWrite(rule), rule).toBeNull()
    }
  })
})

describe('pluginRunDeny', () => {
  it('closes hidden, local and instruction files to a run whose rule reaches every folder', () => {
    const names = ['.*', '*.local.*']
      .concat(['AGENTS.md', 'CLAUDE.md', 'AGENTS.override.md', 'CLAUDE.local.md'])
      .sort()
    for (const rule of ['Edit(**/*.meeting)', 'Edit(*.meeting)', 'Edit(**/journal.md)']) {
      const deny = pluginRunDeny(['Read', rule])
      const under = (anchor: string): string[] =>
        deny
          .filter((denied) => denied.startsWith(`Edit(${anchor}`))
          .map((denied) => denied.slice(`Edit(${anchor}`.length, -1))
          .sort()
      expect(under('**/'), rule).toEqual(names)
      expect(under('/**/'), rule).toEqual(names)
    }
  })

  it('adds nothing to a run that writes named folders', () => {
    expect(pluginRunDeny(['Read', 'Read(**)', 'Edit(digests/**)', 'Bash(git log:*)'])).toEqual([])
  })
})
