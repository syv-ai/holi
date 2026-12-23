import { describe, expect, it } from 'vitest'
import { fileTypeOf, pluginRunDeny, readPluginAllowList } from '../src/plugin-rules'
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
      ['md', 'MD', 'mdx', 'json', 'yaml', 'toml', 'js', 'mjs', 'sh', 'html', 'app', 'env', 'git']
        .concat(['claude', 'holi', 'secrets', 'local'])
        .map((type) => `Edit(**/*.${type})`),
    )
  })

  it('refuses a file type on a tool whose path no agent reads', () => {
    expectRefused(['Write(**/*.meeting)', 'MultiEdit(*.meeting)', 'NotebookEdit(**/*.meeting)'])
  })

  it('refuses a local file named in every folder', () => {
    expectRefused(['Edit(**/notes.local.meeting)'])
    expectTaken(['Edit(**/notes.meeting)'])
  })

  it('refuses for each agent the rules it cannot start a run with', () => {
    expectRefused(['Edit(**/*.meeting)', 'Edit(/Digest.md)', 'Bash(git log:*)'], 'codex')
    expectTaken(['Read', 'Edit(digests/**)'], 'codex')
    expectRefused(['Edit(**/*.meeting)'], 'pi')
    expectTaken(['Read', 'Edit(digests/**)', 'Bash(git log:*)'], 'pi')
  })
})

describe('fileTypeOf', () => {
  it('names the type of a file-type rule and of nothing else', () => {
    expect(fileTypeOf('Edit(**/*.meeting)')).toBe('meeting')
    expect(fileTypeOf('Edit(*.deck)')).toBe('deck')
    for (const rule of ['Read(*.deck)', 'Edit(notes/*.deck)', 'Edit(**/a.deck)', 'Edit']) {
      expect(fileTypeOf(rule), rule).toBeNull()
    }
  })
})

describe('pluginRunDeny', () => {
  it('closes hidden, local and instruction files to a run whose rule reaches every folder', () => {
    for (const rule of ['Edit(**/*.meeting)', 'Edit(*.meeting)', 'Edit(/**/task.*.md)']) {
      expect(pluginRunDeny(['Read', rule]), rule).toEqual(
        expect.arrayContaining([
          'Edit(**/.*)',
          'Edit(**/*.local.*)',
          'Edit(**/AGENTS.md)',
          'Edit(**/CLAUDE.md)',
        ]),
      )
    }
  })

  it('adds nothing to a run that writes named folders', () => {
    expect(pluginRunDeny(['Read', 'Read(**)', 'Edit(digests/**)', 'Bash(git log:*)'])).toEqual([])
  })
})
