import { describe, expect, it } from 'vitest'
import { AGENT_SURFACE_DIRS, AGENT_SURFACE_FILES, MACHINE_STATE_DIR } from '../src/path-safety'
import { RUN_WRITE_TOOLS, runRuleError } from '../src/run-rules'

const refused = (rule: string): boolean => runRuleError(rule) !== null

function expectRefused(rules: readonly string[]): void {
  for (const rule of rules) expect(refused(rule), rule).toBe(true)
}

function expectTaken(rules: readonly string[]): void {
  for (const rule of rules) expect(refused(rule), rule).toBe(false)
}

describe('runRuleError', () => {
  it('takes one rule per item: a tool, or a tool and one balanced specifier that ends it', () => {
    expectRefused([
      '',
      '  ',
      'Read,Edit',
      'Read Edit',
      'Read, Edit(tilbud/**)',
      'Edit(tilbud/**) Read',
      'Edit(tilbud/**),Read',
      'Edit(tilbud/**)(.claude/**)',
      'Read(x)Edit(**)',
      'Edit(tilbud/**))',
      'Edit(tilbud/**',
      'Read(',
      'Edit)(',
      '(Edit)',
      'Bash(echo ")")',
      'Edit(tilbud/**)\nEdit',
      'Edit(tilbud/\nnoter/**)',
      'Read(noter/\r**)',
      '*',
      'mcp__*',
      'mcp__*__read',
    ])
    expectTaken([
      'Read',
      'WebFetch(domain:example.com)',
      'Read(Kunder (aktive) 2026/**)',
      'Edit(Kunder (aktive) 2026/**)',
      'Edit(./Finance (2024)/**)',
      'Bash(git commit -m "x (y) z":*)',
      'Bash(git log *)',
      'Bash(echo $(date) x)',
      'mcp__files__*',
      'mcp__github__get_*',
      'mcp__files__read',
      '  Edit(tilbud/**)  ',
    ])
  })

  it('refuses a write rule with no path, or one in which no segment begins with a name', () => {
    for (const tool of RUN_WRITE_TOOLS) {
      expectRefused([tool, `${tool}()`, `${tool}( )`, `${tool}(**)`, `${tool}(/**)`])
      expectTaken([`${tool}(tilbud/**)`])
    }
    expectRefused(['Edit(./**)', 'Edit(**/*.md)', 'Edit(*.md)', 'Edit(*/**)', 'Edit(!tilbud/**)'])
    expectRefused(['Edit(?/**)', 'Edit([a-z]*/**)', 'Edit(**/*.*)'])
    expectTaken([
      'Edit(/tilbud/**)',
      'Edit(./tilbud/**/*.md)',
      'Edit(tilbud/*.md)',
      'Edit(journal.md)',
      'Edit(**/task.*.md)',
      'Edit(**/kladde-*.md)',
      'Edit(tilbud/a*)',
      'Edit(kunder/c*.md)',
      'Edit(møder/m*.md)',
      'Edit(kunder/c*/**)',
      'Edit(noter/[a-c]*.md)',
      'Edit(kunde-*/settings/**)',
      'Edit(*/workflows/**)',
      'Edit(Æbler og pærer/**)',
    ])
  })

  it('refuses a write rule that leaves the vault or that it cannot read as a path', () => {
    expectRefused([
      'Edit(~/**)',
      'Edit(~/noter/**)',
      'Edit(//Users/ada/**)',
      'Edit(../andet/**)',
      'Edit(tilbud/../../andet/**)',
      'Edit(tilbud\\noter/**)',
      'Edit(\\.claude/**)',
    ])
  })

  it('refuses a write rule with a hidden segment, wherever it stands', () => {
    expectRefused([
      'Edit(.claude/**)',
      'Edit(/.claude/**)',
      'Edit(./.holi/memory/**)',
      'Edit(**/.holi/holis/**)',
      'Edit(tilbud/.claude/**)',
      'Edit(.github/workflows/**)',
      'Edit(.mcp.json)',
      'Edit(tilbud/.env)',
      'Edit(.*/**)',
      'Edit(tilbud/{.claude,x}/**)',
      'Edit(tilbud/{x,.claude}/**)',
      'Edit(tilbud/[.]claude/**)',
    ])
    for (const dir of [...AGENT_SURFACE_DIRS, MACHINE_STATE_DIR]) {
      expectRefused([`Edit(${dir}/**)`, `Edit(**/${dir}/**)`])
    }
  })

  it('refuses a write rule that names an instruction file, in any folder and letter case', () => {
    expectRefused([
      'Edit(AGENTS.md)',
      'Edit(agents.md)',
      'Edit(tilbud/CLAUDE.md)',
      'Edit(**/Claude.md)',
      'Edit(tilbud/CLAUDE.local.md)',
    ])
    expectTaken(['Edit(tilbud/AGENTS-noter.md)', 'Edit(tilbud/agenter/**)'])
  })

  it('refuses a name that floats to any folder when it is one a protected folder holds', () => {
    for (const file of AGENT_SURFACE_FILES) expectRefused([`Edit(${file})`, `Edit(**/${file})`])
    for (const name of ['memory', 'settings', 'holis', 'schedules', 'state', 'hooks', 'skills']) {
      expectRefused([`Edit(${name})`, `Edit(**/${name}/**)`, `Edit(*/${name}/x.md)`])
      expectRefused([`Edit(${name.toUpperCase()})`, `Edit(?holi/${name}/**)`])
      expectTaken([`Edit(${name}/**)`, `Edit(noter/${name}/**)`, `Edit(kunde-*/${name}/**)`])
    }
    expectRefused(['Edit(settings.json)', 'Edit(**/settings.json)', 'Edit(AGENTS.override.md)'])
    expectTaken(['Edit(noter/MEMORY.md)', 'Edit(noter/settings.json)'])
  })

  it('refuses a write or shell tool spelled in another letter case', () => {
    expectRefused(['edit(tilbud/**)', 'WRITE(tilbud/**)', 'bash(git log:*)', 'notebookedit(a/**)'])
  })

  it('refuses a shell rule that names no command', () => {
    for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
      expectRefused([tool, `${tool}()`, `${tool}(*)`, `${tool}(:*)`, `${tool}(* --version)`])
      expectTaken([`${tool}(git log:*)`])
    }
    expectTaken(['Bash(holi holis remember:*)', 'Bash(npm run test *)'])
  })

  it('leaves every other tool as written', () => {
    expectTaken(['Read', 'Read(**)', 'Read(.claude/**)', 'Glob', 'Grep', 'WebSearch', 'Agent'])
  })
})
