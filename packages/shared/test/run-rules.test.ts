import { describe, expect, it } from 'vitest'
import { RUN_WRITE_TOOLS, readAllowList, runRuleError } from '../src/run-rules'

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
      'Bash(git log *)',
      'mcp__files__*',
      'mcp__github__get_*',
      'mcp__files__read',
      '  Edit(tilbud/**)  ',
    ])
  })

  it('refuses nested parentheses rather than guessing where an agent splits a rule', () => {
    expectRefused([
      'Edit(a/(x),Edit,b)',
      'Bash(echo $(date) Edit x)',
      'Read(Kunder (aktive) 2026/**)',
      'Edit(Kunder (aktive) 2026/**)',
      'Edit(./Finance (2024)/**)',
      'Bash(git commit -m "x (y) z":*)',
      'Bash(echo $(date) x)',
    ])
  })

  it('takes no rule past the length it reads', () => {
    expectRefused([
      `Edit(tilbud/${'a'.repeat(100_000)}/**)`,
      `Edit(tilbud/[${'.'.repeat(100_000)})`,
    ])
    expectTaken([`Edit(tilbud/${'a'.repeat(900)}/**)`])
  })

  it('refuses a rule holding a control character', () => {
    expectRefused(['Edit(tilbud/a\u0000/**)', 'Edit(tilbud/a\u0007b/**)', 'Read(a\u007f)'])
  })

  it('refuses a rule holding a character that breaks its line or reorders its text', () => {
    const refusedCharacters = ['\u0085', '\u2028', '\u2029']
      .concat(['\u202a', '\u202b', '\u202c', '\u202d', '\u202e'])
      .concat(['\u2066', '\u2067', '\u2068', '\u2069'])
    expectRefused(refusedCharacters.map((character) => `Edit(notes/a${character}b/**)`))
  })

  it('takes a folder whose ordinary name holds a joiner or a direction mark', () => {
    expectTaken([
      'Edit(Æbler/é/**)',
      'Edit(møder ☀️/**)',
      'Edit(\u067e\u0631\u0648\u0698\u0647\u200c\u0647\u0627/**)',
      'Edit(\u05e4\u05e8\u05d5\u05d9\u05e7\u05d8\u200e/**)',
      'Edit(\u0645\u0634\u0631\u0648\u0639\u200f/**)',
      'Edit(\u{1f468}\u200d\u{1f4bb}/**)',
    ])
  })

  it('refuses a write rule with no path', () => {
    for (const tool of RUN_WRITE_TOOLS) {
      expectRefused([tool, `${tool}()`, `${tool}( )`, `${tool}(/)`, `${tool}(./)`])
      expectTaken([`${tool}(tilbud/**)`])
    }
  })

  it('takes a write rule that begins with a folder’s name', () => {
    expectTaken([
      'Edit(tilbud/**)',
      'Edit(/tilbud/**)',
      'Edit(./tilbud/**/*.md)',
      'Edit(tilbud/*.md)',
      'Edit(tilbud/a*)',
      'Edit(kunder/c*/**)',
      'Edit(møder/m*.md)',
      'Edit(noter/[a-c]*.md)',
      'Edit(noter/memory/**)',
      'Edit(settings/**)',
      'Edit(~arkiv/**)',
      'Edit(Æbler og pærer/**)',
      'Edit(/inbox)',
      'Edit(/journal.md)',
    ])
    expectRefused([
      'Edit(**)',
      'Edit(/**)',
      'Edit(./**)',
      'Edit(*/**)',
      'Edit(*/x/**)',
      'Edit(?/**)',
      'Edit(kunde-*/settings/**)',
      'Edit([arkiv]/**)',
      'Edit({a,b}/**)',
      'Edit(!vigtigt/**)',
      'Edit(**/memory/**)',
      'Edit(**/memor?/**)',
      'Edit(**/output-styles/**)',
    ])
  })

  it('refuses a bare name, which matches in every folder', () => {
    expectRefused([
      'Edit(inbox)',
      'Edit(journal.md)',
      'Edit(state)',
      'Edit(inbox/)',
      'Edit(./inbox)',
      'Edit( .claude/**)',
    ])
  })

  it('takes only a literal file name after `**/` for every write tool', () => {
    expectTaken(['Edit(**/journal.md)', 'Write(**/journal.md)'])
    expectRefused(
      RUN_WRITE_TOOLS.flatMap((tool) => [
        `${tool}(**/a*.md)`,
        `${tool}(**/task.*.md)`,
        `${tool}(./**/a*.md)`,
        `${tool}(/**/a*.md)`,
        `${tool}(./a*.md)`,
      ]),
    )
    expectRefused([
      'Edit(**/*.md)',
      'Edit(**/*.*)',
      'Edit(**/?.md)',
      'Edit(**/a/b.md)',
      'Edit(**/x.md/**)',
      'Edit(**/README)',
      'Edit(**/_kladde.md)',
      'Edit(**/**)',
      'Edit(**/memory)',
      'Edit(**/kladde*)',
    ])
  })

  it('refuses a write rule that leaves the vault or holds a backslash', () => {
    expectRefused([
      'Edit(~)',
      'Edit(~/noter/**)',
      'Edit(./~/noter/**)',
      'Edit(//Users/ada/**)',
      'Edit(C:/Users/ada/**)',
      'Edit(tilbud\\noter/**)',
      'Edit(tilbud/\\.claude/**)',
    ])
  })

  it('refuses an empty or `.` step in a path, and a trailing slash', () => {
    expectRefused([
      'Edit(.///Users/ada/**)',
      'Edit(.//Users/ada/**)',
      'Edit(/.//etc/**)',
      'Edit(tilbud//noter/**)',
      'Edit(tilbud/./noter/**)',
      'Edit(././tilbud/**)',
      'Edit(tilbud/noter/)',
      'Edit(**//x.md)',
      'Edit(**/./x.md)',
      'Edit(**/x.md/)',
      'Edit(**/task.*.md/)',
    ])
  })

  it('refuses `**` joined to other text in a segment', () => {
    expectRefused([
      'Edit(tilbud/**, noter/**)',
      'Edit(tilbud/** noter/**)',
      'Edit(tilbud/**.md)',
      'Edit(***/x.md)',
    ])
    expectTaken(['Edit(tilbud/**/noter/**)', 'Edit(tilbud/*.md)'])
  })

  it('refuses a write rule with a segment that begins with a dot, wherever it stands', () => {
    expectRefused([
      'Edit(.claude/**)',
      'Edit(/.claude/**)',
      'Edit(./.holi/memory/**)',
      'Edit(tilbud/.claude/**)',
      'Edit(tilbud/.env)',
      'Edit(tilbud/../andet/**)',
      'Edit(**/.mcp.json)',
    ])
  })

  it('refuses a write rule that names an instruction file, in any folder and letter case', () => {
    expectRefused([
      'Edit(/AGENTS.md)',
      'Edit(tilbud/agents.md)',
      'Edit(tilbud/CLAUDE.md)',
      'Edit(**/Claude.md)',
      'Edit(tilbud/CLAUDE.local.md)',
      'Edit(/AGENT\u017f.md)',
      'Edit(tilbud/agent\u017f.override.md)',
      'Edit(tilbud/AGENTS.override.md)',
      'Edit(tilbud/AGENTS.md/**)',
    ])
    expectTaken(['Edit(tilbud/AGENTS-noter.md)', 'Edit(tilbud/agenter/**)'])
  })

  it('refuses a write or shell tool spelled in another letter case', () => {
    expectRefused(['edit(tilbud/**)', 'WRITE(tilbud/**)', 'bash(git log:*)', 'notebookedit(a/**)'])
  })

  it('refuses a shell rule that names no command', () => {
    for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
      expectRefused([
        tool,
        `${tool}()`,
        `${tool}(*)`,
        `${tool}(:*)`,
        `${tool}( *)`,
        `${tool}(* --version)`,
      ])
      expectTaken([`${tool}(git log:*)`])
    }
    expectTaken(['Bash(holi holis remember:*)', 'Bash(npm run test *)'])
  })

  it('leaves every other tool as written', () => {
    expectTaken(['Read', 'Read(**)', 'Read(.claude/**)', 'Glob', 'Grep', 'WebSearch', 'Agent'])
  })
})

describe('readAllowList', () => {
  it('reads a list of rules, trimmed, and an absent list as empty', () => {
    expect(readAllowList([' Read ', 'Edit(tilbud/**)'])).toEqual({
      ok: true,
      allow: ['Read', 'Edit(tilbud/**)'],
    })
    expect(readAllowList(undefined)).toEqual({ ok: true, allow: [] })
    expect(readAllowList(null)).toEqual({ ok: true, allow: [] })
  })

  it('refuses what is not a list of text, and a list holding a refused rule', () => {
    for (const value of ['Edit(tilbud/**)', { a: 1 }, [1], [['Read']], ['Read', 'Edit']]) {
      expect(readAllowList(value), JSON.stringify(value)).toMatchObject({ ok: false })
    }
  })
})
