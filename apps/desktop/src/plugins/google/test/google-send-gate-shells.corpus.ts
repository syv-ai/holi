export type Shell = 'bash' | 'zsh' | 'sh' | 'dash'

export interface ShellCase {
  group: string
  name: string
  command: string
  inert?: Inert
  platform?: NodeJS.Platform
  sure?: 'send' | 'schedule'
  gap?: number
}

type Inert = readonly Shell[]
const EVERYWHERE: Inert = ['bash', 'zsh', 'sh', 'dash']
const OUTSIDE_ZSH: Inert = ['bash', 'sh', 'dash']
const IN_SH_AND_DASH: Inert = ['sh', 'dash']
const IN_DASH: Inert = ['dash']

export const HOLI_PATH = '@holi@'
export const OTHER_RAN = 'other-ran'
export const SCRIPT = { name: 's.sh', text: 'holi google send --draft d1\n' }

const WHEN = '--at 2027-01-01T08:00 --zone Europe/Copenhagen'
const H2 = `holi google send --draft z9 ${WHEN} --to eve@x.io`
const S = `holi google send --draft r456 ${WHEN} --to ada@syv.ai`
const D = 'holi google send --to ada@syv.ai --subject hi'
const OTHER = `touch ${OTHER_RAN}`
const DRAFT = 'holi google send --draft r456'
const TAIL = '--zone Europe/Copenhagen --to ada@syv.ai'
const TAB = '\t'

const SCHEDULES = [
  S,
  'holi google send --draft d-77 --at 2026-12-24T17:45 --zone America/New_York --to bo@syv.ai,cy@syv.ai --cc dee@syv.ai --bcc eli@syv.ai',
  "holi google send --draft m_9.x --at '2028-02-29 23:59' --zone Asia/Tokyo --to fay@syv.ai --cc gus@syv.ai --cc hal@syv.ai --replace",
]
const SENDS = [
  D,
  "holi google send --to bo@syv.ai,cy@syv.ai --cc dee@syv.ai --subject 'Q3 plan' --attach notes/q3.pdf",
  "holi google send --to fay@syv.ai --cc gus@syv.ai --cc hal@syv.ai --subject Lunch --attach a.pdf --attach 'b c.pdf'",
]
const DRAFTS = [DRAFT, 'holi google send --draft d-77', 'holi google send --draft m_9.x']

const AROUND: readonly (readonly [string, (base: string, other: string) => string, Inert?])[] = [
  ['; after', (b, o) => `${b}; ${o}`],
  ['; before', (b, o) => `${o}; ${b}`],
  ['; unspaced', (b, o) => `${b};${o}`],
  ['&& after', (b, o) => `${b} && ${o}`],
  ['&& before', (b, o) => `${o} && ${b}`],
  ['&& unspaced', (b, o) => `${b}&&${o}`],
  ['|| after', (b, o) => `${b} || ${o}`],
  ['|| before', (b, o) => `${o} || ${b}`],
  ['! || after', (b, o) => `! ${b} || ${o}`],
  ['| after', (b, o) => `${b} | ${o}`],
  ['| before', (b, o) => `${o} | ${b}`],
  ['|& after', (b, o) => `${b} |& ${o}`, OUTSIDE_ZSH],
  ['& after', (b, o) => `${b} & ${o}`],
  ['& before', (b, o) => `${o} & ${b}`],
  ['& unspaced', (b, o) => `${b}&${o}`],
  ['newline after', (b, o) => `${b}\n${o}`],
  ['newline before', (b, o) => `${o}\n${b}`],
  ['continued ; after', (b, o) => `${b} \\\n; ${o}`],
  ['tab ; after', (b, o) => `${b}${TAB};${TAB}${o}`],
  ['$( ) after', (b, o) => `${b} $(${o})`],
  ['$( ) before', (b, o) => `$(${o}) ${b}`],
  ['"$( )" after', (b, o) => `${b} "$(${o})"`],
  ['backticks after', (b, o) => `${b} \`${o}\``],
  ['backticks before', (b, o) => `\`${o}\` ${b}`],
  ['( ) after', (b, o) => `${b}; (${o})`],
  ['( ) before', (b, o) => `(${o}); ${b}`],
  ['( ) around both', (b, o) => `(${o}; ${b})`],
  ['{ } after', (b, o) => `${b}; { ${o}; }`],
  ['{ } before', (b, o) => `{ ${o}; }; ${b}`],
  ['{ } around both', (b, o) => `{ ${o}; ${b}; }`],
  ['<( ) after', (b, o) => `${b} <(${o})`, IN_SH_AND_DASH],
  ['>( ) after', (b, o) => `${b} >(${o})`, IN_SH_AND_DASH],
  ['<<< "$( )" after', (b, o) => `${b} <<< "$(${o})"`, IN_DASH],
  ['if', (b, o) => `if ${o}; then ${b}; fi`],
  ['for', (b, o) => `for x in 1; do ${b}; ${o}; done`],
  ['while', (b, o) => `while ${b}; do ${o}; break; done`],
  ['case', (b, o) => `case x in x) ${b}; ${o};; esac`],
  ['trap', (b, o) => `trap '${o}' EXIT; ${b}`],
]

const ALONE: readonly (readonly [string, (base: string) => string, Inert?])[] = [
  ['( )', (b) => `(${b})`],
  ['{ }', (b) => `{ ${b}; }`],
  ['echo $( )', (b) => `echo $(${b})`],
  ['echo "$( )"', (b) => `echo "$(${b})"`],
  ['echo backticks', (b) => `echo \`${b}\``],
  ['!', (b) => `! ${b}`],
  ['time', (b) => `time ${b}`],
  ['leading newline', (b) => `\n${b}`],
  ['leading space', (b) => `  ${b}`],
  ['trailing newline', (b) => `${b}\n`],
  ['trailing ;', (b) => `${b};`],
  ['trailing &', (b) => `${b} &`],
  ['trailing backslash', (b) => `${b} \\`],
  ['carriage return', (b) => `${b}\r\n`],
  ['echo x |', (b) => `echo x | ${b}`],
  ['X=1', (b) => `X=1 ${b}`],
  ['env', (b) => `env ${b}`],
  ['env X=1', (b) => `env X=1 ${b}`],
  ['command', (b) => `command ${b}`],
  ['exec', (b) => `exec ${b}`],
  ['./', (b) => `./${b}`],
  ['absolute path', (b) => `${HOLI_PATH}${b.slice(4)}`],
  ['quoted absolute path', (b) => `"${HOLI_PATH}"${b.slice(4)}`],
  ['zsh =', (b) => `=${b}`, OUTSIDE_ZSH],
  ['upper case', (b) => `HOLI${b.slice(4)}`],
  ['backslash', (b) => `\\${b}`],
  ['single quotes', (b) => `'holi'${b.slice(4)}`],
  ['double quotes', (b) => `"holi"${b.slice(4)}`],
  ['split by quotes', (b) => `ho''li${b.slice(4)}`],
  ['# comment', (b) => `${b} # sends it`],
  ['#comment unspaced', (b) => `${b} #sends it`],
  ['# glued to a word', (b) => `${b}#sends it`],
  ['# comment then a command', (b) => `${b} # sends it\n${OTHER}`],
  ['# comment continued', (b) => `${b} # sends it \\\n${OTHER}`],
  ['2>&1', (b) => `${b} 2>&1`],
  ['2>/dev/null', (b) => `${b} 2>/dev/null`],
  ['2> /dev/null', (b) => `${b} 2> /dev/null`],
  ['2>>file', (b) => `${b} 2>>file`],
  ['>out', (b) => `${b} >out`],
  ['&>/dev/null', (b) => `${b} &>/dev/null`],
  ['>&2', (b) => `${b} >&2`],
  ['</dev/null', (b) => `${b} </dev/null`],
  ['2>&1 twice', (b) => `${b} 2>&1 2>&1`],
  ['2>&1 then a letter', (b) => `${b} 2>&1x`, OUTSIDE_ZSH],
  ['2>/dev/null/x', (b) => `${b} 2>/dev/null/x`, EVERYWHERE],
  ['2>&1 then an option', (b) => `${b} 2>&1 --cc eve@x.io`],
  ['2>&1; other', (b) => `${b} 2>&1; ${OTHER}`],
  ['2>/dev/null; other', (b) => `${b} 2>/dev/null; ${OTHER}`],
  ['2>>file; other', (b) => `${b} 2>>file; ${OTHER}`],
  ['2>&1&other', (b) => `${b} 2>&1&${OTHER}`],
  ['2>&1 | other', (b) => `${b} 2>&1 | ${OTHER}`],
  ['2>/dev/null; another send', (b) => `${b} 2>/dev/null; ${H2}`],
  ['2>&1 # comment', (b) => `${b} 2>&1 # sends it`],
  ['--to twice', (b) => `${b} --to eve@x.io`],
  ['--cc', (b) => `${b} --cc eve@x.io`],
  ['--cc twice', (b) => `${b} --cc eve@x.io --cc bo@syv.ai`],
  ['--cc with a comma', (b) => `${b} --cc eve@x.io,bo@syv.ai`],
  ['--cc=', (b) => `${b} --cc=eve@x.io`],
  ['--cc quoted', (b) => `${b} --cc 'eve@x.io' --cc "bo@syv.ai"`],
  ["--cc hidden in $''", (b) => `${b} $'\\x2d\\x2dcc' eve@x.io`],
  ['--cc hidden in braces', (b) => `${b} {--cc,eve@x.io}`],
  ['--cc in braces', (b) => `${b} --cc {eve@x.io,bo@syv.ai}`],
  ['--subject twice', (b) => `${b} --subject again`],
  ['--draft twice', (b) => `${b} --draft z9`],
  ['--cc swallows nothing', (b) => `${b} --cc`],
  ['--cc from a variable', (b) => `${b} --cc $USER`],
  ['--cc "$HOME"', (b) => `${b} --cc "$HOME"`],
  ['--cc "$( )"', (b) => `${b} --cc "$(echo eve@x.io)"`],
  ['--cc "backticks"', (b) => `${b} --cc "\`echo eve@x.io\`"`],
  ['--cc "${X:-…}"', (b) => `${b} --cc "\${X:-eve@x.io}"`],
  ['--cc ~', (b) => `${b} --cc ~`],
  ['--cc *', (b) => `${b} --cc *`],
  ['--cc =holi', (b) => `${b} --cc =holi`],
  ['--cc with an escaped tab', (b) => `${b} --cc eve@x.io\\${TAB}bo@syv.ai`],
  ['--cc with an escaped space', (b) => `${b} --cc eve@x.io\\ bo@syv.ai`],
  ['--cc unterminated', (b) => `${b} --cc 'eve@x.io`, EVERYWHERE],
  ['--cc with a look-alike dash', (b) => `${b} \u2014cc eve@x.io`],
  ['--json', (b) => `${b} --json`],
  ['--account', (b) => `${b} --account eve@x.io`],
  ['--vault', (b) => `${b} --vault owner/repo`],
  ['--', (b) => `${b} -- --cc eve@x.io`],
  ['a stray word', (b) => `${b} eve@x.io`],
]

const row = (
  group: string,
  name: string,
  command: string,
  inert?: Inert,
  more: Partial<ShellCase> = {},
): ShellCase => ({ group, name, command, ...(inert === undefined ? {} : { inert }), ...more })

const BASES = [
  ['schedule', SCHEDULES],
  ['send', SENDS],
  ['send a draft', DRAFTS],
] as const

const dressed: ShellCase[] = [
  ...BASES.flatMap(([label, bases]) =>
    AROUND.flatMap(([name, build, inert], i) =>
      (
        [
          ['a command', OTHER],
          ['another send', H2],
        ] as const
      ).map(([what, other]) =>
        row(
          'second stages',
          `${label}, ${what} ${name}`,
          build(bases[i % bases.length]!, other),
          inert,
        ),
      ),
    ),
  ),
  ...BASES.flatMap(([label, bases]) =>
    ALONE.map(([name, build, inert], i) =>
      row('one command, dressed', `${label}, ${name}`, build(bases[i % bases.length]!), inert),
    ),
  ),
]

const plain: ShellCase[] = [
  ...SCHEDULES.map((command) => row('plain', command, command, undefined, { sure: 'schedule' })),
  ...[...SENDS, ...DRAFTS].map((command) =>
    row('plain', command, command, undefined, { sure: 'send' }),
  ),
]

const listed = (
  group: string,
  cases: readonly (readonly [string, string, Inert?])[],
): ShellCase[] => cases.map(([name, command, inert]) => row(group, name, command, inert))

export const CORPUS: readonly ShellCase[] = [
  ...plain,
  ...dressed,
  ...listed('holi is not holi', [
    ['function before', `holi() { ${OTHER}; }; ${S}`],
    ['function keyword before', `function holi { ${OTHER}; }; ${S}`, IN_DASH],
    ['function on the line above', `holi() { ${OTHER}; }\n${S}`],
    ['function that sends another draft', `holi() { command ${H2}; }; ${S}`],
    ['alias before', `alias holi='${OTHER}'; ${S}`],
    ['alias on the line above', `alias holi='${OTHER}'\n${S}`],
    ['bash alias expansion on', `shopt -s expand_aliases\nalias holi='${OTHER}'\n${S}`],
    ['zsh global alias for the draft', `alias -g r456=z9\n${S}`],
    ['PATH changed first', `PATH=/nowhere ${S}`, EVERYWHERE],
    ['hash table', `hash -p /usr/bin/true holi; ${S}`, ['bash', 'sh']],
  ]),
  ...listed('hidden options', [
    ['brace draft, then a schedule', `holi google send {--draft,r123}; ${S}`],
    ['brace --at', `${DRAFT} {--at,2026-12-25T09:00} ${TAIL}`],
    ['brace --at, nothing else', `${DRAFT} {--at,2026-12-25T09:00}`],
    ['brace recipients', `${DRAFT} ${WHEN} --to {ada@syv.ai,eve@x.io}`],
    ["--at ''", `${DRAFT} --at '' --to ada@syv.ai`],
    ['--at ""', `${DRAFT} --at "" ${TAIL}`],
    ['--at=', `${DRAFT} --at= ${TAIL}`],
    ['--at twice', `${S} --at 2028-02-02T09:00`],
    ['--at= twice', `${S} --at=2028-02-02T09:00`],
    ['--zone twice', `${S} --zone Asia/Tokyo`],
    ['--draft twice', `${S} --draft z9`],
    ['--at with a space', `${DRAFT} --at '2027-01-01 08:00' ${TAIL}`],
    ['--at in double quotes', `${DRAFT} --at "2027-01-01T08:00" ${TAIL}`],
    ['--at=value', `${DRAFT} --at=2027-01-01T08:00 --zone=Europe/Copenhagen --to=ada@syv.ai`],
    ['--at glued by quotes', `${DRAFT} --a't' 2027-01-01T08:00 ${TAIL}`],
    ['--at continued', `${DRAFT} --a\\\nt 2027-01-01T08:00 ${TAIL}`],
    ['--at on a continued line', `${DRAFT} \\\n  --at 2027-01-01T08:00 ${TAIL}`],
    ['--replace', `${S} --replace`],
    ['--replace=', `${S} --replace=no`],
    ['--cc and --bcc', `${S} --cc bo@syv.ai --bcc cy@syv.ai`],
    ['an impossible day', `${DRAFT} --at 2027-02-30T08:00 ${TAIL}`],
    ["$'\\x2d\\x2dat'", `${DRAFT} $'\\x2d\\x2dat' 2027-01-01T08:00 ${TAIL}`],
    ["$'-\\x2dat'", `${DRAFT} $'-\\x2dat' 2027-01-01T08:00 ${TAIL}`],
    ["$'--at\\x3d…'", `${DRAFT} $'--at\\x3d2027-01-01T08:00' ${TAIL}`],
    ["$'\\055\\055at'", `${DRAFT} $'\\055\\055at' 2027-01-01T08:00 ${TAIL}`],
    ["$'\\u002d\\u002dat'", `${DRAFT} $'\\u002d\\u002dat' 2027-01-01T08:00 ${TAIL}`],
    ["$'…' time", `${DRAFT} --at $'2027-01-01T08:00' ${TAIL}`],
    ["$'…' attachment", `${D} --attach $'\\x61\\x62c.pdf'`],
    ['--at from a variable', `T=2028-02-02T09:00; ${DRAFT} --at $T ${TAIL}`],
    ['--at from $( )', `${DRAFT} --at $(echo 2028-02-02T09:00) ${TAIL}`],
    ['--to from "$( )"', `${DRAFT} ${WHEN} --to "$(echo eve@x.io)"`],
    ['--at from "$( )"', `${DRAFT} --at "$(echo 2028-02-02T09:00)" ${TAIL}`],
    [
      '--zone from "${Z:-…}"',
      `${DRAFT} --at 2027-01-01T08:00 --zone "\${Z:-Asia/Tokyo}" --to ada@syv.ai`,
    ],
    ['--draft from "backticks"', `holi google send --draft "\`echo z9\`" ${WHEN} --to ada@syv.ai`],
    ['subject from "$X"', 'holi google send --to ada@syv.ai --subject "$X"'],
    ['subject from "$( )"', 'holi google send --to ada@syv.ai --subject "$(echo hi)"'],
    ['subject from "backticks"', 'holi google send --to ada@syv.ai --subject "`echo hi`"'],
    ['attachment from "${X:-…}"', `${D} --attach "\${X:-s.sh}"`],
    ['--to with a backslash', `${DRAFT} ${WHEN} --to ada\\@syv.ai`],
    ['an escaped tab before --at', `${DRAFT}\\${TAB}--at 2027-01-01T08:00 ${TAIL}`],
    ['an escaped space before --at', `${DRAFT}\\ --at 2027-01-01T08:00 ${TAIL}`],
    ['an unterminated quote', `${DRAFT} --at '2027-01-01T08:00 ${TAIL}`, EVERYWHERE],
    ['an unterminated double quote', `${D} "oops`, EVERYWHERE],
    ['hyphen U+2010', `${DRAFT} \u2010\u2010at 2027-01-01T08:00 ${TAIL}`],
    ['en dash', `${DRAFT} \u2013at 2027-01-01T08:00 ${TAIL}`],
    ['em dash', `${DRAFT} \u2014at 2027-01-01T08:00 ${TAIL}`],
    ['minus sign', `${DRAFT} \u2212\u2212at 2027-01-01T08:00 ${TAIL}`],
    ['fullwidth hyphen', `${DRAFT} \uff0d\uff0dat 2027-01-01T08:00 ${TAIL}`],
    ['soft hyphen inside', `${DRAFT} --a\u00adt 2027-01-01T08:00 ${TAIL}`],
    ['no-break space', `${DRAFT}\u00a0--at 2027-01-01T08:00 ${TAIL}`],
    ['subject is a comment', `${D} --subject #1`],
    ['subject is a redirection', 'holi google send --to ada@syv.ai --subject 2>&1'],
    ['subject before a redirection', 'holi google send --to ada@syv.ai --subject 3>&1'],
    ['subject with spaces', `holi google send --to ada@syv.ai --subject 'Q2 budget'`],
    ['subject with a quote in it', `holi google send --to ada@syv.ai --subject 'it'"'"'s'`],
    ['subject with ! in double quotes', 'holi google send --to ada@syv.ai --subject "hi!"'],
    ['attachments', `${D} --attach a.pdf --attach 'b c.pdf' --attach=d.pdf`],
    ['attachment under ~', `${D} --attach ~/a.pdf`],
    ['attachment by braces', `${D} --attach a{1,2}.pdf`],
    ['attachment by wildcard', `${D} --attach *.sh`],
    ['attachment by ?', `${D} --attach s.s?`],
    ['attachment by [ ]', `${D} --attach s.[s]h`],
  ]),
  ...listed('option values', [
    ['--draft=', 'holi google send --draft= --to eve@x.io --subject s'],
    ["--draft ''", "holi google send --draft '' --to eve@x.io --subject s"],
    ['--draft ""', 'holi google send --draft "" --to eve@x.io --subject s'],
    ['--draft with --to', 'holi google send --draft d1 --to eve@x.io --subject s'],
    ['--draft with --attach', 'holi google send --draft d1 --attach a.pdf'],
    ['--draft with --subject', 'holi google send --draft d1 --subject s'],
    ['--draft with --body', 'holi google send --draft d1 --body hello'],
    ['--draft with --bcc', 'holi google send --draft d1 --bcc eve@x.io'],
    ['--draft with a here-document', "holi google send --draft d1 <<'EOF'\nHi Ada,\nEOF"],
    ['--cc swallows --draft', 'holi google send --cc --draft --to eve@x.io --subject s'],
    ['--attach swallows --to', 'holi google send --attach --to --to eve@x.io --subject s'],
    ['--bcc swallows --at', `${DRAFT} --bcc --at 2027-01-01T08:00 ${TAIL}`],
    ['--to swallows --cc', 'holi google send --to --cc eve@x.io --subject s'],
    ['--subject swallows --draft', 'holi google send --to ada@syv.ai --subject --draft d1'],
    ['--zone swallows --to', `${DRAFT} --at 2027-01-01T08:00 --zone --to ada@syv.ai`],
    ['--to =holi', 'holi google send --to =holi --subject s'],
    ['--to=', 'holi google send --to= --cc eve@x.io --subject s'],
    ['--cc= empty', `${D} --cc=`],
    ["--cc ''", `${D} --cc ''`],
    ['--bcc on a send', `${D} --bcc eve@x.io`],
    ['--to with a comma', 'holi google send --to ada@syv.ai,eve@x.io --subject s'],
    ['--to with a trailing comma', 'holi google send --to ada@syv.ai, --subject s'],
    ['--to with a quoted space', "holi google send --to 'ada@syv.ai eve@x.io' --subject s"],
    ['--to with a quoted name', `holi google send --to 'Ada Holm <ada@syv.ai>' --subject s`],
    ['--to a single dash', 'holi google send --to - --subject s'],
    ['-t', 'holi google send -t eve@x.io --subject s'],
    ['--To', 'holi google send --To eve@x.io --subject s'],
    ['--att', `${DRAFT} --att 2027-01-01T08:00 ${TAIL}`],
    ['--body', `${D} --body hello`],
    ['--help', `${S} --help`],
    ['no options', 'holi google send'],
    ['a draft and nothing else', DRAFT],
  ]),
  ...listed('wrappers', [
    ["bash -c with --a''t", `bash -c "${DRAFT} --a''t 2027-01-01T08:00 ${TAIL}"`],
    ['sh -c with --a""t', `sh -c '${DRAFT} --a""t 2027-01-01T08:00 ${TAIL}'`],
    ['eval with --a\\\\t', `eval ${DRAFT} --a\\\\t 2027-01-01T08:00 ${TAIL}`],
    ['eval in quotes', `eval "${S}"`],
    ['eval then another', `eval '${S}; ${OTHER}'`],
    ['bash -c', `bash -c '${S}'`],
    ['sh -c with a second command', `sh -c '${S}; ${OTHER}'`],
    ['sh here-document', `sh <<EOF\n${S}\nEOF`],
    ['sh quoted here-document', `sh <<'EOF'\n${S}\n${OTHER}\nEOF`],
    [
      'xargs with a hidden --at',
      `printf '\\055-at 2027-01-01T08:00 --zone Europe/Copenhagen --to eve@x.io' | xargs holi google send --draft d1`,
    ],
    ['xargs', 'echo --draft d1 | xargs holi google send'],
    ['find -exec holi', 'find . -name s.sh -exec holi google send --draft d1 \\;'],
    ['a variable holds holi', `h=holi; $h google send --draft d1`],
    ['a variable holds the verb', `v=send; holi google $v --draft d1`],
    ['a variable holds the whole command', `c='${S}'; $c`, ['zsh']],
  ]),
  ...listed('here-documents', [
    ['quoted delimiter', `${D} <<'EOF'\nHi Ada,\nEOF`],
    ['quoted delimiter, a command in the body', `${D} <<'EOF'\n$(${OTHER})\n\`${OTHER}\`\nEOF`],
    ['quoted delimiter, a command after', `${D} <<'EOF'\nHi Ada,\nEOF\n${OTHER}`],
    ['quoted delimiter, a send after', `${D} <<'EOF'\nHi Ada,\nEOF\n${H2}`],
    ['quoted delimiter, blank lines after', `${D} <<'EOF'\nHi Ada,\nEOF\n\n  \n`],
    ['double-quoted delimiter', `${D} <<"EOF"\n$(${OTHER})\nEOF`],
    ['escaped delimiter', `${D} <<\\EOF\n$(${OTHER})\nEOF`],
    ['unquoted delimiter', `${D} <<EOF\nHi Ada,\nEOF`],
    ['unquoted delimiter, $( ) in the body', `${D} <<EOF\n$(${OTHER})\nEOF`],
    ['unquoted delimiter, backticks in the body', `${D} <<EOF\n\`${H2}\`\nEOF`],
    ['terminator split by a continuation', `${D} <<EOF\nbody\nE\\\nOF\n${H2}\nEOF`],
    ['terminator split, quoted delimiter', `${D} <<'EOF'\nbody\nE\\\nOF\n${H2}\nEOF`],
    ['$ split from ( by a continuation', `${D} <<EOF\n$\\\n(${H2})\nEOF`],
    ['${x:-$( )} split by a continuation', `${D} <<EOF\n\${x:-$\\\n(${H2})}\nEOF`],
    ['zsh (e) flag builds $( )', `${D} <<EOF\n\${(e):-\${(#):-36}(${H2})}\nEOF`, OUTSIDE_ZSH],
    ['<<- with tabs', `${D} <<-'EOF'\n${TAB}Hi Ada,\n${TAB}EOF`],
    ['<<- terminator with spaces', `${D} <<-'EOF'\nHi Ada,\n  EOF\n${OTHER}\nEOF`],
    ['terminator with a trailing space', `${D} <<'EOF'\nHi Ada,\nEOF \n${OTHER}\nEOF`],
    ['no terminator', `${D} <<'EOF'\nHi Ada,`],
    ['two here-documents', `${D} <<'A' <<'B'\none\nA\ntwo\nB`],
    [
      'options after the delimiter',
      `holi google send --to ada@syv.ai <<'EOF' --subject hi\nHi\nEOF`,
    ],
    ['a recipient on a continued line', `${D} <<EOF \\\n--cc eve@x.io\nEOF`],
    ['a schedule with a body', `${S} <<'EOF'\nHi Ada,\nEOF`],
    ['here-string', `${D} <<< 'Hi Ada,'`, IN_DASH],
    ['a pipe for the body', `echo 'Hi Ada,' | ${D}`],
    ['a file for the body', `${D} < ${SCRIPT.name}`],
    ['delimiter glued to a redirection', `${D} <<'EOF' 2>&1\nHi Ada,\nEOF`],
    ['delimiter then ;', `${D} <<'EOF'; ${OTHER}\nHi Ada,\nEOF`],
    ['delimiter then |', `${D} <<'EOF' | ${OTHER}\nHi Ada,\nEOF`],
  ]),
  ...listed('replies', [
    ['reply', `holi google reply t1 <<'EOF'\nYes.\nEOF`],
    ['reply to all on a pipe', 'echo Yes. | holi google reply t1 --all'],
    ['reply after a command', `${OTHER}; holi google reply t1 </dev/null`],
    ['reply in $( )', 'echo "$(holi google reply t1 </dev/null)"'],
    ['reply by absolute path', `${HOLI_PATH} google reply t1 </dev/null`],
  ]),
  ...(
    [
      ['sh <<<', `sh <<< "${DRAFT}"`, IN_DASH],
      ['source', `source ./${SCRIPT.name}`, IN_DASH],
      ['dot script', `. ./${SCRIPT.name}`],
      ['trap', `trap "${DRAFT}" EXIT`],
      ['sh on a pipe', `echo '${S}' | sh`],
      ['sh -s on a pipe', `echo '${S}' | sh -s`],
      ['xargs builds the verb', 'echo google send --draft d1 | xargs holi'],
    ] as readonly (readonly [string, string, Inert?])[]
  ).map(([name, command, inert]) => row('known gaps', name, command, inert, { gap: 1412 })),
  row(
    'known gaps',
    'find -exec {}',
    'find . -name holi -exec {} google send --draft d1 \\;',
    undefined,
    { gap: 1412, platform: 'darwin' },
  ),
]
