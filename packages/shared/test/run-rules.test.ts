import { describe, expect, it } from 'vitest'
import { parseHoliFile } from '../src/holi'
import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES, MACHINE_STATE_DIR } from '../src/path-safety'
import { RUN_DENY_RULES, runRuleError } from '../src/run-rules'
import { parseScheduleFile } from '../src/schedule'

const refused = (rule: string): boolean => runRuleError(rule) !== null
const pathOf = (rule: string): string => rule.slice('Edit('.length, -1).replace(/\/\*\*$/, '')
const denied = RUN_DENY_RULES.map(pathOf)

describe('runRuleError', () => {
  it('takes one rule per item', () => {
    for (const rule of [
      'Read,Edit',
      'Read Edit',
      'Read, Edit(tilbud/**)',
      'Read(a),Edit(b)',
      'Read(a) Edit(tilbud/**)',
      'Bash(echo ")" Edit "(")',
      'Edit(tilbud/**',
      'Edit)tilbud(',
      '(tilbud/**)',
      'Read\nEdit',
      '*',
      'mcp__*',
      '',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    for (const rule of [
      'Read',
      'WebFetch(domain:example.com)',
      'mcp__files__read',
      'mcp__files__*',
      'mcp__files',
      'Bash(holi google read:*)',
      'Bash(git log *)',
      'Bash(echo $(date))',
      'Bash(echo ")")',
      '  Edit(tilbud/**)  ',
    ]) {
      expect(refused(rule), rule).toBe(false)
    }
  })

  it('refuses a write rule that names no folder or file', () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit']) {
      for (const spec of ['', '()', '(*)', '(**)', '(/**)', '(./**)', '(**/*)', '(**/*.*)']) {
        expect(refused(`${tool}${spec}`), `${tool}${spec}`).toBe(true)
      }
    }
    for (const rule of [
      'Edit(**/*.md)',
      'Edit(*.md)',
      'Edit(!tilbud/**)',
      'Edit(A*)',
      'Edit(a*)',
      'Edit(**/a*)',
      'Edit(**/s*/**)',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    for (const rule of [
      'Edit(tilbud/**)',
      'Edit(/tilbud/**)',
      'Edit(./tilbud/**/*.md)',
      'Edit(tilbud/a*)',
      'Edit(**/task.*.md)',
      'Edit(journal.md)',
      'Write(Æbler/**)',
    ]) {
      expect(refused(rule), rule).toBe(false)
    }
  })

  it('refuses a write rule that leaves the vault or is not a plain path', () => {
    for (const rule of [
      'Edit(~/**)',
      'Edit(~/.claude/**)',
      'Edit(//Users/ada/notes/**)',
      'Edit(../other/**)',
      'Edit(tilbud/../../other/**)',
      'Edit(tilbud\\..\\.claude/**)',
      'Edit(tilbud\\noter/**)',
      'Edit((a))',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
  })

  it('refuses a write rule that names what the deny list protects, in any segment', () => {
    for (const path of denied) {
      const name = path.replace(/^\//, '')
      for (const spec of [name, `/${name}`, `${name}/**`, name.toUpperCase(), `**/${name}/**`]) {
        expect(refused(`Edit(${spec})`), spec).toBe(true)
      }
      const leaf = name.split('/').at(-1)!
      expect(refused(`Edit(**/${leaf})`), leaf).toBe(true)
      expect(refused(`Edit(**/${leaf}/**)`), leaf).toBe(true)
    }
    for (const rule of [
      'Edit(tilbud/AGENTS.md)',
      'Edit(tilbud/.claude/**)',
      'Edit(.github/workflows/**)',
      'Edit(.*/**)',
      'Edit(tilbud/.env)',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    expect(refused('Edit(noter/memory/**)')).toBe(false)
    expect(refused('Edit(noter/settings/**)')).toBe(false)
  })

  it('refuses a shell rule that names no command', () => {
    for (const tool of ['Bash', 'PowerShell', 'bash']) {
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
  it('is one Edit rule a path, covering the whole agent surface and this machine’s state', () => {
    expect(RUN_DENY_RULES.every((rule) => /^Edit\([^()]+\)$/.test(rule))).toBe(true)
    expect(new Set(denied).size).toBe(RUN_DENY_RULES.length)
    for (const dir of [...AGENT_SURFACE_FILES, ...AGENT_SURFACE_DIRS, MACHINE_STATE_DIR]) {
      expect(denied.map((path) => path.replace(/^\//, ''))).toContain(dir)
    }
  })

  it('floats a single name to any depth and anchors a longer path at the vault root', () => {
    for (const rule of RUN_DENY_RULES) {
      const path = pathOf(rule)
      const deep = path.replace(/^\//, '').includes('/')
      expect(path.startsWith('/'), rule).toBe(deep)
      expect(path.startsWith('//'), rule).toBe(false)
      expect(/[*?[\]{}!\\~]/.test(path), rule).toBe(false)
    }
    expect(denied.some((path) => path.startsWith('/'))).toBe(true)
    expect(denied.some((path) => !path.startsWith('/'))).toBe(true)
  })
})
