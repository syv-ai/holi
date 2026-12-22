import { describe, expect, it } from 'vitest'
import { parseHoliFile } from '../src/holi'
import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES, MACHINE_STATE_DIR } from '../src/path-safety'
import { runAskRules, runRuleError } from '../src/run-rules'
import { parseScheduleFile } from '../src/schedule'

const refused = (rule: string): boolean => runRuleError(rule) !== null

const ROOT = '/Users/ada/vault'
const MUST_ASK_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  'MEMORY.md',
  'USER.local.md',
  'CLAUDE.local.md',
  'AGENTS.override.md',
  '.mcp.json',
]
const MUST_ASK_DIRS = [
  '.claude',
  '.holi/memory',
  '.holi/schedules',
  '.holi/holis',
  '.holi/state',
  '.holi/settings',
  '.codex',
  '.pi',
  '.agents',
  '.git',
]
const MUST_ASK = [...MUST_ASK_FILES, ...MUST_ASK_DIRS]

describe('runRuleError', () => {
  it('takes one rule per item', () => {
    for (const rule of [
      'Read,Edit',
      'Read Edit',
      'Read, Edit(tilbud/**)',
      'Read(a),Edit(b)',
      'Read(a) Edit(tilbud/**)',
      'Bash(echo ")" Edit "(")',
      'Bash(echo $(true) Bash x)',
      'Bash(echo $(date) Edit x)',
      'Bash(echo $(date),Edit)',
      'mcp__*__read',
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
      'mcp__github__get_*',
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
      'Edit(?/**)',
      'Monitor',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    for (const rule of [
      'Edit(tilbud/**)',
      'Edit(/tilbud/**)',
      'Edit(./tilbud/**/*.md)',
      'Edit(tilbud/b*)',
      'Edit(tilbud/*.md)',
      'Edit(**/task.*.md)',
      'Edit(**/kladde-*.md)',
      'Edit(./Finance (2024)/**)',
      'Edit(journal.md)',
      'Write(Æbler/**)',
      'MultiEdit(tilbud/**)',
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
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
  })

  it('refuses a write rule that names what a run must ask for, in any segment', () => {
    for (const name of MUST_ASK) {
      for (const spec of [name, `/${name}`, `${name}/**`, name.toUpperCase(), `**/${name}/**`]) {
        expect(refused(`Edit(${spec})`), spec).toBe(true)
      }
      const leaf = name.split('/').at(-1)!
      expect(refused(`Edit(**/${leaf})`), leaf).toBe(true)
      expect(refused(`Edit(**/${leaf.slice(0, -1)}?/**)`), leaf).toBe(true)
      expect(refused(`Edit(**/${leaf.slice(0, 2)}*)`), leaf).toBe(true)
    }
    for (const rule of [
      'Edit(tilbud/AGENTS.md)',
      'Edit(tilbud/.claude/**)',
      'Edit(.github/workflows/**)',
      'Edit(.*/**)',
      'Edit(tilbud/.env)',
      'Edit(AGENTS.*)',
      'Edit(tilbud/a*)',
      'Edit(A*)',
      'Edit(**/a*)',
      'Edit(?claude/settings.json)',
      'Edit(*/memor?/a.md)',
      'Edit(**/s*/**)',
      'Edit(kunde-*/settings/**)',
    ]) {
      expect(refused(rule), rule).toBe(true)
    }
    expect(refused('Edit(noter/memory/**)')).toBe(false)
    expect(refused('Edit(noter/settings/**)')).toBe(false)
    expect(refused('Edit(noter/s*/**)')).toBe(false)
  })

  it('refuses a shell rule that names no command', () => {
    for (const tool of ['Bash', 'PowerShell', 'bash', 'Monitor']) {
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

describe('runAskRules', () => {
  const rules = runAskRules(ROOT)
  const specs = rules.map((rule) => rule.slice('Edit('.length, -1))

  it('is Edit rules alone, since Edit rules cover every built-in tool that edits a file', () => {
    expect(rules.every((rule) => /^Edit\(.+\)$/.test(rule))).toBe(true)
  })

  it('asks for each protected file and folder, floating by its name and anchored at the vault', () => {
    for (const file of MUST_ASK_FILES) {
      expect(specs, file).toContain(`/${ROOT}/${file}`)
      if (!file.includes('/')) expect(specs, file).toContain(file)
    }
    for (const dir of MUST_ASK_DIRS) {
      expect(specs, dir).toContain(`/${ROOT}/${dir}/**`)
      expect(specs, dir).toContain(`${dir}/**`)
    }
    expect(specs).toHaveLength(2 * MUST_ASK.length)
  })

  it('covers the app-wide agent surface and this machine’s state', () => {
    for (const path of [...AGENT_SURFACE_FILES, ...AGENT_SURFACE_DIRS, MACHINE_STATE_DIR]) {
      expect(MUST_ASK, path).toContain(path)
    }
  })

  it('leaves out the anchored forms for a root it cannot spell as an absolute pattern', () => {
    for (const root of ['C:\\Users\\ada\\vault', '/Users/ada/va*lt', '/Users/ada/[vault]']) {
      expect(runAskRules(root)).toEqual(rules.slice(0, MUST_ASK.length))
    }
  })

  it('holds no rule a run may allow', () => {
    for (const rule of rules.slice(0, MUST_ASK.length)) expect(refused(rule), rule).toBe(true)
  })
})
