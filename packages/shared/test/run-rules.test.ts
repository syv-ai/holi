import { describe, expect, it } from 'vitest'
import { parseHoliFile } from '../src/holi'
import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES } from '../src/path-safety'
import { RUN_DENY_RULES, runRuleError } from '../src/run-rules'
import { parseScheduleFile } from '../src/schedule'

const refused = (rule: string): boolean => runRuleError(rule) !== null

describe('runRuleError', () => {
  it('takes one rule per item', () => {
    for (const rule of [
      'Read,Edit',
      'Read Edit',
      'Read, Edit(tilbud/**)',
      'Read(a),Edit(b)',
      'Read(a) Edit(tilbud/**)',
      'Edit(tilbud/**',
      'Edit)tilbud(',
      '(tilbud/**)',
      'Read\nEdit',
      '',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    for (const rule of [
      'Read',
      'WebFetch(domain:example.com)',
      'mcp__files__read',
      'Bash(holi google read:*)',
      'Bash(git log *)',
      'Bash(echo $(date))',
      '  Edit(tilbud/**)  ',
    ]) {
      expect(refused(rule), rule).toBe(false)
    }
  })

  it('refuses a write rule that names no folder or file', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      for (const spec of ['', '()', '(*)', '(**)', '(/**)', '(./**)', '(**/*)', '(**/*.*)']) {
        expect(refused(`${tool}${spec}`), `${tool}${spec}`).toBe(true)
      }
    }
    for (const rule of ['Edit(**/*.md)', 'Edit(*.md)', 'Edit(.*/**)', 'Edit(!tilbud/**)', 'edit']) {
      expect(refused(rule), rule).toBe(true)
    }
    for (const rule of [
      'Edit(tilbud/**)',
      'Edit(/tilbud/**)',
      'Edit(./tilbud/**/*.md)',
      'Edit(**/task.*.md)',
      'Edit(journal.md)',
      'Write(Æbler/**)',
    ]) {
      expect(refused(rule), rule).toBe(false)
    }
  })

  it('refuses a write rule that leaves the vault', () => {
    for (const rule of [
      'Edit(~/**)',
      'Edit(~/.claude/**)',
      'Edit(//Users/ada/notes/**)',
      'Edit(../other/**)',
      'Edit(tilbud/../../other/**)',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
  })

  it('refuses a write rule that reaches the agent surface, by any of its files and folders', () => {
    for (const file of AGENT_SURFACE_FILES) {
      expect(refused(`Edit(${file})`), file).toBe(true)
      expect(refused(`Edit(/${file.toLowerCase()})`), file).toBe(true)
    }
    for (const dir of AGENT_SURFACE_DIRS) {
      expect(refused(`Edit(${dir}/**)`), dir).toBe(true)
      expect(refused(`Write(./${dir}/notes/x.md)`), dir).toBe(true)
      expect(refused(`Edit(${dir.split('/')[0]}/**)`), dir).toBe(true)
      expect(refused(`Edit(${dir.split('/')[0]}/*/x.md)`), dir).toBe(true)
    }
    expect(refused('Edit(notes/AGENTS.md)')).toBe(false)
    expect(refused('Edit(.github/workflows/**)')).toBe(false)
  })

  it('refuses a shell rule that names no command', () => {
    for (const tool of ['Bash', 'PowerShell']) {
      for (const spec of ['', '()', '(*)', '( * )', '(:*)', '(* --version)', '(*:*)']) {
        expect(refused(`${tool}${spec}`), `${tool}${spec}`).toBe(true)
      }
    }
    expect(refused('Bash(holi tasks complete:*)')).toBe(false)
    expect(refused('Bash(npm run *)')).toBe(false)
  })

  it('is the rule a Holi and a schedule both read their `allow` by', () => {
    const schedule = (rule: string) =>
      parseScheduleFile(
        `---\ncron: "0 9 * * *"\nallow:\n  - '${rule}'\n---\nGo.\n`,
        '.holi/schedules/x.md',
      )
    const holi = (rule: string) =>
      parseHoliFile(`allow:\n  - '${rule}'\ninstructions: x\n`, '.holi/holis/x.yaml')
    for (const rule of [
      'Edit',
      'Write',
      'Edit(**)',
      'Bash',
      'Bash(*)',
      'Read,Edit',
      'NotebookEdit',
    ]) {
      expect(schedule(rule).ok, rule).toBe(false)
      expect(holi(rule).ok, rule).toBe(false)
    }
    expect(schedule('Edit(tilbud/**)').ok).toBe(true)
    expect(holi('Edit(tilbud/**)').ok).toBe(true)
  })
})

describe('RUN_DENY_RULES', () => {
  it('holds a rule for every file and folder of the agent surface, none of which a run may allow', () => {
    expect(RUN_DENY_RULES).toHaveLength(AGENT_SURFACE_FILES.length + AGENT_SURFACE_DIRS.length)
    for (const root of [...AGENT_SURFACE_FILES, ...AGENT_SURFACE_DIRS]) {
      expect(
        RUN_DENY_RULES.some((rule) => rule.includes(root)),
        root,
      ).toBe(true)
    }
    for (const rule of RUN_DENY_RULES) expect(refused(rule), rule).toBe(true)
  })
})
