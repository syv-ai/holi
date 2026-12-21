import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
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
  MARKER,
  SCRIPT,
  type Shell,
  type ShellCase,
} from './google-send-gate-shells.corpus'

const SHIPPED = fileURLToPath(new URL('../main/vault/shipped/.claude/', import.meta.url))
const GATE = join(SHIPPED, 'hooks/google-send-gate.mjs')
const SKILL = join(SHIPPED, 'skills/gmail-calendar/SKILL.md')

const SYSTEM_PATH = '/usr/bin:/bin'
const SHELL_ARGS: Record<Shell, readonly string[]> = {
  bash: ['--noprofile', '--norc'],
  zsh: ['-f'],
  sh: [],
  dash: [],
}
const SHELLS = Object.keys(SHELL_ARGS) as Shell[]
const installed = (shell: Shell) =>
  spawnSync(shell, ['-c', 'exit 0'], { env: { PATH: SYSTEM_PATH } }).status === 0

const FAKE_HOLI = `#!/bin/sh
IFS= read -r first && fed=1 || fed=\${first:+1}
printf '%s\\0' "$#" "\${fed:-0}" "$@" >> "$HOLI_GATE_LOG"
`

interface Call {
  argv: string[]
  fed: boolean
}

interface Run {
  calls: Call[]
  marker: boolean
}

interface Gate {
  asked: boolean
  read: { kind: string } | null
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
    .map((command) => ({ group: 'skill examples', name: command, command }))
}

const SKILL_EXAMPLES = skillExamples()
const CASES = [...CORPUS, ...SKILL_EXAMPLES]
const appliesTo = (shell: Shell) => (entry: ShellCase) => entry.shells?.includes(shell) ?? true

const root = mkdtempSync(join(tmpdir(), 'holi-send-gate-'))
const bin = join(root, 'bin')
const holi = join(bin, 'holi')
const written = (entry: ShellCase) => entry.command.replaceAll(HOLI_PATH, holi)

const gates = new Map<ShellCase, Gate>()
const runs = new Map<string, Run>()
const keyOf = (shell: Shell, entry: ShellCase) => `${shell}\n${CASES.indexOf(entry)}`
const runOf = (shell: Shell, entry: ShellCase) => runs.get(keyOf(shell, entry))!

function finished(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; input?: string },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      timeout: 5_000,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout!.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    child.on('error', reject)
    child.on('close', () => resolve({ stdout, stderr }))
    child.stdin?.end(options.input)
  })
}

async function ask(command: string): Promise<Gate> {
  const { stdout, stderr } = await finished(process.execPath, [GATE], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    }),
  })
  const said = /^holi-google-send-gate: (\{.*\})$/m.exec(stderr)
  return {
    asked:
      stdout !== '' &&
      (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string } })
        .hookSpecificOutput.permissionDecision === 'ask',
    read: said === null ? null : (JSON.parse(said[1]!) as { kind: string }),
  }
}

async function inShell(shell: Shell, command: string, at: string): Promise<Run> {
  const cwd = join(at, 'cwd')
  const home = join(at, 'home')
  const log = join(at, 'log')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(home)
  symlinkSync(holi, join(cwd, 'holi'))
  writeFileSync(join(cwd, SCRIPT.name), SCRIPT.text)
  await finished(shell, [...SHELL_ARGS[shell], '-c', command], {
    cwd,
    env: { PATH: `${bin}:${SYSTEM_PATH}`, HOME: home, ZDOTDIR: home, HOLI_GATE_LOG: log },
  })
  const words = existsSync(log) ? readFileSync(log, 'utf8').split('\0').slice(0, -1) : []
  const calls: Call[] = []
  for (let i = 0; i < words.length; i += 2 + Number(words[i])) {
    calls.push({ argv: words.slice(i + 2, i + 2 + Number(words[i])), fed: words[i + 1] === '1' })
  }
  return { calls, marker: existsSync(join(cwd, MARKER)) }
}

const registry = createCapabilityRegistry()
registry.register(
  GOOGLE_NAMESPACES,
  googleCapabilities({
    accounts: {} as GoogleAccountsManager,
    dataFor: async () => null,
    settings: {
      read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
      write: async () => {},
    },
  }),
)

const sendsMail = ({ calls }: Run) =>
  calls.some(({ argv }) => argv[0] === 'google' && (argv[1] === 'send' || argv[1] === 'reply'))

function handed(run: Run): unknown {
  if (run.marker) return 'another command ran'
  if (run.calls.length !== 1) return `holi ran ${run.calls.length} times`
  const request = resolveArgv(run.calls[0]!.argv, registry.commands(), '')
  if (request.kind !== 'run' || request.name !== 'google.send')
    return `holi does not read it as a send: ${request.kind}`
  const { params } = request
  const all = (name: string): string[] => {
    const value = params[name] ?? []
    return typeof value === 'string' ? [value] : value
  }
  const addresses = (name: string) =>
    all(name)
      .flatMap((value) => value.split(','))
      .map((address) => address.trim())
      .filter(Boolean)
  const scheduled = ['at', 'zone', 'replace'].some((name) => Object.hasOwn(params, name))
  return {
    kind: scheduled ? 'schedule' : 'send',
    ...(scheduled
      ? {
          at: all('at')[0]?.replace(' ', 'T'),
          zone: all('zone')[0],
          replace: Object.hasOwn(params, 'replace'),
        }
      : {}),
    draft: all('draft')[0] ?? null,
    to: addresses('to'),
    cc: addresses('cc'),
    bcc: addresses('bcc'),
    subject: all('subject')[0] ?? null,
    attachments: all('attach'),
  }
}

const CONFIDENT = ['send', 'schedule']
const ranNothing = (run: Run) => !run.marker && run.calls.length === 0

async function pooled(tasks: readonly (() => Promise<void>)[]): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < tasks.length) await tasks[next++]!()
  }
  await Promise.all(Array.from({ length: availableParallelism() }, worker))
}

beforeAll(async () => {
  mkdirSync(bin)
  writeFileSync(holi, FAKE_HOLI)
  chmodSync(holi, 0o755)
  await pooled([
    ...CASES.map((entry) => async () => {
      gates.set(entry, await ask(written(entry)))
    }),
    ...SHELLS.filter(installed).flatMap((shell) =>
      CASES.filter(appliesTo(shell)).map((entry) => async () => {
        const at = join(root, shell, String(CASES.indexOf(entry)))
        runs.set(keyOf(shell, entry), await inShell(shell, written(entry), at))
      }),
    ),
  ])
}, 120_000)

afterAll(() => rmSync(root, { recursive: true, force: true }))

const titled = (entries: readonly ShellCase[]) =>
  entries.map(
    (entry) =>
      [
        `${entry.group}: ${entry.name}${entry.gap === undefined ? '' : ` (#${entry.gap})`}`,
        entry,
      ] as const,
  )

for (const shell of SHELLS) {
  const entries = CASES.filter(appliesTo(shell))
  const known = entries.filter((entry) => entry.gap !== undefined)
  const covered = entries.filter((entry) => entry.gap === undefined)

  describe.skipIf(!installed(shell))(`the send gate against a real ${shell}`, () => {
    it('records what holi is handed, and a second command writes in the temporary directory', async () => {
      const run = await inShell(
        shell,
        `holi google send --to ada@syv.ai --subject 'two words' <<'EOF'; touch ${MARKER}\nHi\nEOF`,
        join(root, shell, 'control'),
      )
      expect(run).toEqual({
        calls: [
          { argv: ['google', 'send', '--to', 'ada@syv.ai', '--subject', 'two words'], fed: true },
        ],
        marker: true,
      })
    })

    it.each(titled(covered))('is never confident and wrong: %s', (_title, entry) => {
      const { read } = gates.get(entry)!
      const run = runOf(shell, entry)
      const unsure = read === null || !CONFIDENT.includes(read.kind)
      expect(read).toEqual(unsure || ranNothing(run) ? read : handed(run))
    })

    it.each(titled(covered))('asks whenever mail is sent: %s', (_title, entry) => {
      expect(gates.get(entry)!.asked || !sendsMail(runOf(shell, entry))).toBe(true)
    })

    it.each(titled(known))('sends mail, a known gap: %s', (_title, entry) => {
      expect(sendsMail(runOf(shell, entry))).toBe(true)
    })

    it.fails.each(titled(known))('asks for a known gap: %s', (_title, entry) => {
      expect(gates.get(entry)!.asked).toBe(true)
    })
  })
}

describe('the send gate on the commands the skill teaches', () => {
  it.each(SKILL_EXAMPLES.map((entry) => [entry.command, entry] as const))(
    'is sure about %s',
    (command, entry) => {
      expect(gates.get(entry)!.read?.kind).toBe(command.includes('--at ') ? 'schedule' : 'send')
    },
  )
})
