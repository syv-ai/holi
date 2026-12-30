import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveArgv } from '../../../main/bridge/cli'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import type { GoogleAccountsManager } from '../main/accounts'
import { googleCapabilities, GOOGLE_NAMESPACES } from '../main/capabilities'
import {
  CORPUS,
  HOLI_PATH,
  OTHER_RAN,
  SCRIPT,
  type Shell,
  type ShellCase,
} from './google-send-gate-shells.corpus'

const SHIPPED = fileURLToPath(
  new URL('../../agent/main/claude/vault/shipped/.claude/', import.meta.url),
)
const GATE = join(SHIPPED, 'hooks/google-send-gate.mjs')
const SKILL = fileURLToPath(
  new URL('../main/vault/shipped/.claude/skills/gmail-calendar/SKILL.md', import.meta.url),
)

const SPAWNS_AT_ONCE = 4
const SPAWN_TIMEOUT = 20_000
const SETUP_TIMEOUT = 240_000
const ROOT_PREFIX = 'holi-send-gate-'
const STALE_AFTER = 3_600_000

const SYSTEM_PATH = '/usr/bin:/bin'
const SHELL_ARGS: Record<Shell, readonly string[]> = {
  bash: ['--noprofile', '--norc'],
  zsh: ['-f'],
  sh: [],
  dash: [],
}
const SHELLS = Object.keys(SHELL_ARGS) as Shell[]
const prints = (shell: Shell, script: string) => {
  const home = mkdtempSync(join(tmpdir(), 'holi-shell-probe-'))
  try {
    return spawnSync(shell, [...SHELL_ARGS[shell], '-c', script], {
      cwd: home,
      env: { PATH: SYSTEM_PATH, HOME: home, ZDOTDIR: home },
      encoding: 'utf8',
      timeout: SPAWN_TIMEOUT,
    }).stdout
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
const PIPE_STDERR = new Set(
  SHELLS.filter((shell) => prints(shell, ': |& cat >/dev/null; echo here') === 'here\n'),
)
const installed = (shell: Shell) => prints(shell, 'echo here') === 'here\n'
const asDeclared = (shell: Shell) =>
  installed(shell) && (shell !== 'sh' || prints('sh', 'echo "$BASH_VERSION"') !== '\n')

const FAKE_HOLI = `#!/bin/sh
IFS= read -r first && fed=1 || fed=\${first:+1}
printf '%s\\0' "$#" "\${fed:-0}" "$@" >> "$HOLI_GATE_LOG"
`

interface Call {
  argv: string[]
  fed: boolean
}

interface Run {
  failure: string | null
  calls: Call[]
  other: boolean
}

type Read = { kind: string } & Record<string, unknown>

interface Gate {
  failure: string | null
  asked: boolean
  read: Read | null
}

function skillExamples(): ShellCase[] {
  const blocks = readFileSync(SKILL, 'utf8').matchAll(/^```sh\n(.*?)^```/gms)
  const examples: string[] = []
  for (const [, block] of blocks) {
    const lines = block!.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (!/^holi google send\b/.test(lines[i]!)) continue
      const example = [lines[i]!]
      while (example.at(-1)!.endsWith('\\')) example.push(lines[++i]!)
      const tag = /<<'(\w+)'/.exec(example.join('\n'))?.[1]
      while (tag !== undefined && example.at(-1) !== tag) example.push(lines[++i]!)
      examples.push(example.join('\n').replace(/<[A-Za-z]+>/g, 'r123'))
    }
  }
  return examples
    .flatMap((example) => [
      example.replace(/\[([^\]]+)\]/g, '$1'),
      example.replace(/ ?\[[^\]]+\]/g, ''),
    ])
    .filter((command, i, all) => all.indexOf(command) === i)
    .map((command) => ({
      group: 'skill examples',
      name: command,
      command,
      ...(command.includes('--at ')
        ? command.includes('--account ') && command.includes('--fingerprint ')
          ? { sure: 'schedule' as const }
          : {}
        : { sure: 'send' as const }),
    }))
}

const SKILL_EXAMPLES = skillExamples()
const ROWS = [...CORPUS, ...SKILL_EXAMPLES]
const HERE = ROWS.filter(({ platform }) => platform === undefined || platform === process.platform)

let root = ''
let stopped = false
const children = new Set<ChildProcess>()
const pools: Promise<unknown>[] = []
const holi = () => join(root, 'bin', 'holi')
const written = (row: ShellCase) => row.command.replaceAll(HOLI_PATH, holi())

const gates = new Map<ShellCase, Gate>()
const runs = new Map<string, Run>()
const keyOf = (shell: Shell, row: ShellCase) => `${shell}\n${ROWS.indexOf(row)}`

interface Finished {
  stdout: string
  stderr: string
  failure: string | null
}

function finished(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; input?: string },
): Promise<Finished> {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      timeout: SPAWN_TIMEOUT,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    children.add(child)
    let stdout = ''
    let stderr = ''
    const done = (failure: string | null) => {
      children.delete(child)
      resolve({ stdout, stderr, failure })
    }
    child.stdout!.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    child.on('error', (error) => done(`did not start: ${error.message}`))
    child.on('close', (code, signal) =>
      done(code === null ? `was killed by ${signal ?? 'a signal'} before it finished` : null),
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(options.input)
  })
}

async function ask(command: string): Promise<Gate> {
  const { stdout, stderr, failure } = await finished(process.execPath, [GATE], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    }),
  })
  if (failure !== null) return { failure, asked: false, read: null }
  const said = /^holi-google-send-gate: (\{.*\})$/m.exec(stderr)
  try {
    return {
      failure: null,
      asked:
        stdout !== '' &&
        (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } })
          .hookSpecificOutput.permissionDecision === 'ask',
      read: said === null ? null : (JSON.parse(said[1]!) as Read),
    }
  } catch {
    return {
      failure: `answered what cannot be read: ${stdout} ${stderr}`,
      asked: false,
      read: null,
    }
  }
}

async function inShell(shell: Shell, command: string, at: string): Promise<Run> {
  const cwd = join(at, 'cwd')
  const home = join(at, 'home')
  const log = join(at, 'log')
  for (const dir of [at, cwd, home]) mkdirSync(dir)
  symlinkSync(holi(), join(cwd, 'holi'))
  writeFileSync(join(cwd, SCRIPT.name), SCRIPT.text)
  const { failure } = await finished(shell, [...SHELL_ARGS[shell], '-c', command], {
    cwd,
    env: {
      PATH: `${join(root, 'bin')}:${SYSTEM_PATH}`,
      HOME: home,
      ZDOTDIR: home,
      HOLI_GATE_LOG: log,
    },
  })
  const words = existsSync(log) ? readFileSync(log, 'utf8').split('\0').slice(0, -1) : []
  const calls: Call[] = []
  for (let i = 0; i < words.length; i += 2 + Number(words[i])) {
    calls.push({ argv: words.slice(i + 2, i + 2 + Number(words[i])), fed: words[i + 1] === '1' })
  }
  return { failure, calls, other: existsSync(join(cwd, OTHER_RAN)) }
}

function pooled(tasks: readonly (() => Promise<void>)[]): Promise<void> {
  let next = 0
  const worker = async () => {
    while (!stopped && next < tasks.length) await tasks[next++]!()
  }
  const pool = Promise.all(Array.from({ length: SPAWNS_AT_ONCE }, worker)).then(() => {})
  pools.push(pool)
  return pool
}

const capabilities = googleCapabilities({
  sendQuestion: async () => {},
  accounts: {} as GoogleAccountsManager,
  dataFor: async () => null,
  settings: {
    read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
    write: async () => {},
  },
})
const registry = createCapabilityRegistry()
registry.register(GOOGLE_NAMESPACES, capabilities)

const STDIN = '\0stdin'
const CONFIDENT = ['send', 'schedule']
const SCHEDULES = ['at', 'zone', 'replace']
const sendsMail = ({ calls }: Run) =>
  calls.some(({ argv }) => argv[0] === 'google' && (argv[1] === 'send' || argv[1] === 'reply'))

function handed(run: Run): string | { read: Read; unreported: string[]; refused: boolean } {
  if (run.other) return 'another command ran'
  if (run.calls.length !== 1) return `holi ran ${run.calls.length} times`
  const request = resolveArgv(run.calls[0]!.argv, registry.commands(), STDIN)
  if (request.kind !== 'run' || request.name !== 'google.send')
    return `holi does not read it as a send: ${request.kind}`
  const { params } = request
  const has = (name: string) => Object.hasOwn(params, name)
  const all = (name: string): string[] => {
    const value = params[name] ?? []
    return typeof value === 'string' ? [value] : value
  }
  const addresses = (name: string) =>
    all(name)
      .flatMap((value) => value.split(','))
      .map((address) => address.trim())
      .filter(Boolean)
  const scheduled = SCHEDULES.some(has)
  let refused = false
  try {
    capabilities['google.send'].params(params)
  } catch {
    refused = true
  }
  return {
    read: {
      kind: scheduled ? 'schedule' : 'send',
      ...(scheduled
        ? { at: all('at')[0]?.replace(' ', 'T'), zone: all('zone')[0], replace: has('replace') }
        : {}),
      draft: all('draft')[0] ?? null,
      account: all('account')[0] ?? null,
      fingerprint: all('fingerprint')[0] ?? null,
      to: addresses('to'),
      cc: addresses('cc'),
      bcc: addresses('bcc'),
      subject: all('subject')[0] ?? null,
      attachments: all('attach'),
    },
    unreported: [
      ...(request.json ? ['--json'] : []),
      ...(request.vault === null ? [] : ['--vault']),
      ...(has('body') && params.body !== STDIN ? ['--body'] : []),
      ...(has('draft') && run.calls[0]!.fed ? ['a message text on stdin beside a draft'] : []),
    ],
    refused,
  }
}

function problems(row: ShellCase, shell: Shell): string[] {
  const gate = gates.get(row)!
  const run = runs.get(keyOf(shell, row))!
  if (gate.failure !== null || run.failure !== null)
    return [
      ...(gate.failure === null ? [] : [`the hook ${gate.failure}`]),
      ...(run.failure === null ? [] : [`${shell} ${run.failure}`]),
    ]
  const found: string[] = []
  const ranNothing = !run.other && run.calls.length === 0
  const inert =
    row.inert === 'pipe-stderr' ? !PIPE_STDERR.has(shell) : (row.inert?.includes(shell) ?? false)
  if (ranNothing !== inert)
    found.push(ranNothing ? 'it ran nothing here' : 'it is declared inert here and ran something')
  const sure = gate.read !== null && CONFIDENT.includes(gate.read.kind)
  if (row.sure !== undefined && gate.read?.kind !== row.sure)
    found.push(`the hook is not sure this is a plain ${row.sure}: ${JSON.stringify(gate.read)}`)
  if (sendsMail(run) && !gate.asked && row.gap === undefined)
    found.push('mail was sent and the hook did not ask')
  if (!sendsMail(run) && !inert && row.gap !== undefined)
    found.push(`the known gap #${row.gap} no longer sends mail here`)
  if (!sure || ranNothing) return found
  const was = handed(run)
  if (typeof was === 'string') return [...found, `the hook is sure, and ${was}`]
  for (const field of new Set([...Object.keys(gate.read!), ...Object.keys(was.read)])) {
    const [read, ran] = [gate.read![field], was.read[field]].map((value) => JSON.stringify(value))
    if (read !== ran) found.push(`the hook is sure ${field} is ${read}, and holi was handed ${ran}`)
  }
  if (was.read.draft === null && (was.read.to as string[]).length === 0)
    found.push('the hook is sure about a send that names nobody and no draft')
  if (/[\p{Cc}\p{Cf}]/u.test(Object.values(gate.read!).flat().join('')))
    found.push('the hook is sure about a value with a control or direction character')
  for (const extra of was.unreported)
    found.push(`the hook is sure, and holi was also handed ${extra}, which it does not report`)
  if (was.refused && was.read.kind === 'send' && was.read.draft !== null)
    found.push('the hook is sure about a draft send that main refuses')
  return found
}

beforeAll(async () => {
  for (const name of readdirSync(tmpdir())) {
    const left = join(tmpdir(), name)
    const age = Date.now() - (statSync(left, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())
    if (name.startsWith(ROOT_PREFIX) && age > STALE_AFTER)
      rmSync(left, { recursive: true, force: true })
  }
  root = mkdtempSync(join(tmpdir(), ROOT_PREFIX))
  mkdirSync(join(root, 'bin'))
  writeFileSync(holi(), FAKE_HOLI)
  chmodSync(holi(), 0o755)
  writeFileSync(join(root, 'bin', 'HOLI'), FAKE_HOLI)
  chmodSync(join(root, 'bin', 'HOLI'), 0o755)
  await pooled(
    HERE.map((row) => async () => {
      gates.set(row, await ask(written(row)))
    }),
  )
}, SETUP_TIMEOUT)

afterAll(async () => {
  stopped = true
  for (const child of children) child.kill('SIGKILL')
  await Promise.allSettled(pools)
  if (root !== '') rmSync(root, { recursive: true, force: true })
})

const titleOf = (row: ShellCase) =>
  `${row.group}: ${row.name}${row.gap === undefined ? '' : ` (#${row.gap})`}`
const elsewhere = (row: ShellCase) => !HERE.includes(row)

it('has bash and sh to run against', () => {
  expect((['bash', 'sh'] as const).filter((shell) => !installed(shell))).toEqual([])
})

it('recognizes safe send examples from the skill and reviewed schedule cases', () => {
  expect(SKILL_EXAMPLES.some(({ sure }) => sure === 'send')).toBe(true)
  expect(CORPUS.some(({ sure }) => sure === 'schedule')).toBe(true)
})

for (const shell of SHELLS) {
  describe.skipIf(!asDeclared(shell))(`the send gate against a real ${shell}`, () => {
    beforeAll(async () => {
      mkdirSync(join(root, shell))
      await pooled(
        HERE.map((row) => async () => {
          const at = join(root, shell, String(ROWS.indexOf(row)))
          runs.set(keyOf(shell, row), await inShell(shell, written(row), at))
        }),
      )
    }, SETUP_TIMEOUT)

    it('records what holi is handed, and a second command writes in the temporary directory', async () => {
      const run = await inShell(
        shell,
        `holi google send --to ada@syv.ai --subject 'two words' <<'EOF'; touch ${OTHER_RAN}\nHi\nEOF`,
        join(root, shell, 'control'),
      )
      expect(run).toEqual({
        failure: null,
        calls: [
          { argv: ['google', 'send', '--to', 'ada@syv.ai', '--subject', 'two words'], fed: true },
        ],
        other: true,
      })
    })

    for (const row of ROWS) {
      it.skipIf(elsewhere(row))(titleOf(row), () => {
        const found = problems(row, shell)
        expect(found, found.join('\n')).toEqual([])
      })
      if (row.gap !== undefined && !(row.inert?.includes(shell) ?? false))
        it.skipIf(elsewhere(row)).fails(`asks for a known gap: ${titleOf(row)}`, () => {
          expect(gates.get(row)!.asked).toBe(true)
        })
    }
  })
}
