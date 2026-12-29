import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnsweredCommand } from '../src/main/bridge/answers'
import { createBridgeServer, type BridgeServer } from '../src/main/bridge/server'
import { createVaultCliInstallations } from '../src/main/bridge/vault-cli'
import type { CommandCaller } from '../src/main/capabilities/registry'
import type { ToolGate } from '../src/main/plugin-api'
import { askFirstFor } from '../src/plugins/agent/main/pi/ask-first'
import { agentToolGates } from '../src/plugins/agent/main/claude/seed'

interface ToolCall {
  toolName: string
  input: Record<string, unknown>
  parentToolCallId?: string
}
type Verdict = { block: true; reason: string } | undefined
type Handler = (event: ToolCall, ctx: unknown) => Promise<Verdict>
type Ask = (text: string, hint: undefined, opts: { signal?: AbortSignal }) => Promise<unknown>

const REMOTE = 'owner/repo'
const HEAD = 'holi google send --to ada@syv.ai --subject Hi'
const mail = (body: string) => `${HEAD} <<'EOF'\n${body}\nEOF`
const SEND = mail('Hello')
const CONNECTOR = 'mcp__claude_ai_Gmail__send_message'
const SHORTENED = 'mcp__company_google_workspace_gmail_connector_productio_5818a393'

let dir: string
let server: BridgeServer
let binDir: string
let gates: readonly ToolGate[]
let sessionIsOpen: boolean
let accepted: AnsweredCommand[]
let callers: (CommandCaller | undefined)[]
let input: ReturnType<typeof vi.fn<Ask>>

const codeIn = (text: string) => /\b\d{4}\b(?! lines)(?=[^\d]*$)/.exec(text)![0]

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "holi pi ask's first-")))
  callers = []
  gates = agentToolGates
  sessionIsOpen = true
  accepted = []
  server = createBridgeServer({
    log: () => {},
    cli: {
      dispatch: async ({ caller }) => {
        callers.push(caller)
        return { value: null, text: 'done' }
      },
      commands: () => [
        {
          name: 'google.send',
          cli: { args: ['body'], stdin: 'body', values: ['to', 'subject', 'attach'], summary: '' },
        },
        { name: 'google.agenda', cli: { args: [], summary: '' } },
      ],
      rootFor: async () => dir,
    },
  })
  await server.start()
  binDir = await createVaultCliInstallations(dir, server, process.execPath).forRemote(REMOTE, false)
  input = vi.fn<Ask>(async (text) => codeIn(text))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await server.stop()
  await rm(dir, { recursive: true, force: true })
})

async function load(): Promise<Handler> {
  const { extension, env } = askFirstFor(
    {
      root: dir,
      toolGates: () => gates,
      privateRoute: server.privateRoute,
      acceptOnce: (command) => {
        accepted.push(command)
        return server.acceptOnce(REMOTE, command)
      },
    },
    binDir,
    () => sessionIsOpen,
  )!
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  const { default: start } = (await import(/* @vite-ignore */ pathToFileURL(extension).href)) as {
    default: (pi: unknown) => void
  }
  let handler: Handler | undefined
  start({ on: (_name: string, given: Handler) => (handler = given) })
  return handler!
}

const person = (more = {}) => ({ hasUI: true, mode: 'tui', ui: { input }, ...more })
const bash = (command: string): ToolCall => ({ toolName: 'bash', input: { command } })
const gateSaying = (script: string): ToolGate[] => [{ ...agentToolGates[0]!, script }]
const asked = () => input.mock.lastCall![0]

async function run({ input: { command } }: ToolCall): Promise<boolean> {
  await promisify(execFile)('/bin/bash', ['-c', String(command)], {
    cwd: dir,
    env: { ...process.env, PATH: [binDir, process.env.PATH].join(delimiter) },
  })
  return callers.at(-1)?.answered === true
}

describe.skipIf(process.platform === 'win32')('a send from a Pi session', () => {
  it('is accepted once after each yes', async () => {
    const onCall = await load()
    for (const times of [1, 2]) {
      const event = bash(SEND)
      expect(await onCall(event, person())).toBeUndefined()
      expect(input).toHaveBeenCalledTimes(times)
      expect(await run(event)).toBe(true)
      expect(await run(event)).toBe(false)
    }
  })

  it('is asked with a new number each time', async () => {
    const onCall = await load()
    for (let i = 0; i < 5; i++) await onCall(bash(SEND), person())
    expect(new Set(input.mock.calls.map(([text]) => codeIn(text))).size).toBeGreaterThan(1)
  })

  it('is accepted with a long text in any alphabet', async () => {
    const event = bash(mail('blåbærgrød '.repeat(20_000)))
    expect(await (await load())(event, person())).toBeUndefined()
    const stdin = 'blåbærgrød '.repeat(20_000) + '\n'
    const answer = /^HOLI_ANSWER=(\w+)/.exec(String(event.input.command))![1]!
    expect(answer).toHaveLength(32)
    expect(accepted.at(-1)?.stdin).toBe(stdin)
  })

  it('keeps the way to an answer out of the environment of its commands', async () => {
    const before = Object.keys(process.env)
    await load()
    expect(Object.keys(process.env).sort()).toEqual(before.sort())
  })

  it.each<[string, Ask]>([
    ['a no', async () => 'no'],
    ['Enter alone', async () => ''],
    ['a dismissed question', async () => undefined],
    ['a yes in words', async () => 'yes'],
    ['another number', async (text) => String(Number(codeIn(text)) + 1)],
    ['the number inside other text', async (text) => `subject ${codeIn(text)}`],
  ])('is blocked on %s', async (_name, answer) => {
    input.mockImplementation(answer)
    const event = bash(SEND)
    expect(await (await load())(event, person())).toMatchObject({ block: true })
    expect(event.input.command).toBe(SEND)
  })

  it('is blocked when the turn is stopped while the question is open', async () => {
    const stop = new AbortController()
    input.mockImplementation(
      (_text, _hint, { signal }) =>
        new Promise((resolve) => {
          signal!.addEventListener('abort', () => resolve(undefined))
          stop.abort()
        }),
    )
    const verdict = await (await load())(bash(SEND), person({ signal: stop.signal }))
    expect(verdict).toMatchObject({ block: true })
  })

  it.each([
    ['print', { hasUI: false, mode: 'print' }],
    ['rpc', { mode: 'rpc' }],
    ['a Pi that does not say its mode', { mode: undefined }],
  ])('is blocked unasked in %s', async (_name, more) => {
    expect(await (await load())(bash(SEND), person(more))).toMatchObject({ block: true })
    expect(input).not.toHaveBeenCalled()
  })

  it.each([
    ['its session has ended', () => (sessionIsOpen = false)],
    ['the plugin with the gate has stopped', () => (gates = [])],
  ])('is blocked after a yes when %s', async (_name, change) => {
    const onCall = await load()
    change()
    expect(await onCall(bash(SEND), person())).toMatchObject({ block: true })
    expect(input).toHaveBeenCalledTimes(1)
  })

  it.each([
    `${HEAD}; holi google respond ev1 --yes`,
    `holi google respond ev1 --yes\n${SEND}`,
    `${SEND}\n${SEND}`,
    `cd notes && ${HEAD}`,
    `echo Hello | ${HEAD}`,
    `${HEAD} --attach "$FILE"`,
    `${HEAD} --attach $(ls)`,
    `${HEAD} --attach *`,
    `${HEAD} <<EOF\nHello\nEOF`,
    `${HEAD} <<'EOF'\nHello`,
    `${HEAD} &`,
    `${SEND}\n\u00a0`,
  ])('is blocked unasked when it is not one plain command: %s', async (command) => {
    expect(await (await load())(bash(command), person())).toMatchObject({ block: true })
    expect(input).not.toHaveBeenCalled()
  })

  it.each([
    `holi google send \\\n  --to "ada@syv.ai" --subject 'Hi there' 2>&1 <<"END" # a note\nHello\nEND\n`,
    'holi google send --to=ada@syv.ai --subject Hi Hello',
  ])('is read as the shell reads it: %s', async (command) => {
    const event = bash(command)
    expect(await (await load())(event, person())).toBeUndefined()
    expect(await run(event)).toBe(true)
  })

  it('is blocked in PowerShell', async () => {
    const event = { toolName: 'powershell', input: { command: HEAD } }
    expect(await (await load())(event, person())).toMatchObject({ block: true })
    expect(input).not.toHaveBeenCalled()
  })

  it.each([
    ['does not ask about', undefined],
    ['fails on', 'process.exit(1)'],
    ['answers in an unknown way on', 'console.log("{}")'],
  ])('is not accepted for a command the gate %s', async (_name, script) => {
    if (script !== undefined) gates = gateSaying(script)
    const event = bash('holi google agenda')
    expect(await (await load())(event, person())).toBeUndefined()
    expect(input).not.toHaveBeenCalled()
    expect(await run(event)).toBe(false)
  })

  it('is blocked unasked when the gate denies it', async () => {
    gates = gateSaying(
      `console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny' } }))`,
    )
    expect(await (await load())(bash(SEND), person())).toMatchObject({ block: true })
    expect(input).not.toHaveBeenCalled()
  })

  it('asks about a mail connector, and blocks it when the gate fails', async () => {
    const event = { toolName: CONNECTOR, input: { to: 'ada@syv.ai' } }
    expect(await (await load())(event, person())).toBeUndefined()
    expect(asked()).toContain('ada@syv.ai')
    gates = gateSaying('process.exit(1)')
    expect(await (await load())(event, person())).toMatchObject({ block: true })
  })

  it('asks about a mail connector whose name Pi shortened', async () => {
    const onCall = await load()
    const reads = { toolName: 'mcp__claude_ai_Gmail__list_labels', input: {} }
    expect(await onCall(reads, person())).toBeUndefined()
    expect(input).not.toHaveBeenCalled()
    expect(await onCall({ toolName: SHORTENED, input: {} }, person())).toBeUndefined()
    expect(input).toHaveBeenCalledTimes(1)
  })

  it('shows one question at a time, each with its own command', async () => {
    let open = 0
    input.mockImplementation(async () => {
      expect(++open).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 20))
      open--
      return ''
    })
    const onCall = await load()
    const nested = (body: string) => ({ ...bash(mail(body)), parentToolCallId: 'c1' })
    await Promise.all([onCall(nested('first'), person()), onCall(nested('second'), person())])
    expect(input.mock.calls.map(([text]) => /first|second/.exec(text)?.[0]).sort()).toEqual([
      'first',
      'second',
    ])
  })
})

describe('the question', () => {
  const shownFor = async (command: string) => {
    await (
      await load()
    )(bash(command), person())
    return asked()
  }

  it('shows the command and says how much of a long text it leaves out', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`)
    const text = await shownFor(mail(lines.join('\n')))
    expect(text).toContain(HEAD)
    expect(text).toContain('ada@syv.ai. ')
    const shown = lines.filter((line) => text.split('\n').includes(`| ${line}`)).length
    expect(shown).toBeGreaterThan(0)
    expect(text).toContain(`${60 - shown} of 60`)
    expect(text.split('\n').length).toBeLessThanOrEqual(13)
  })

  it('makes characters visible that a terminal acts on or hides', async () => {
    const text = await shownFor(mail('a\u001b[2Jb\u202ec\u200bd\u00a0e\rf\u2028g\u3164h'))
    expect(text).toContain('| a\\u{1b}[2Jb\\u{202e}c\\u{200b}d\\u{a0}e\\u{d}f\\u{2028}g\\u{3164}h')
  })

  it('is not asked when the command does not fit, and nothing goes out', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `person${i}@syv.ai`).join(',')
    const event = bash(`holi google send --to ${many} --subject Hi`)
    expect(await (await load())(event, person())).toMatchObject({ block: true })
    expect(input).not.toHaveBeenCalled()
  })
})
