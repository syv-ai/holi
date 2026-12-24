import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolGate } from '../src/main/plugin-api'
import { writeAskFirst } from '../src/plugins/agent/main/pi/ask-first'
import { googleToolGates } from '../src/plugins/google/main/seed'

interface ToolCall {
  toolName: string
  input: Record<string, unknown>
  parentToolCallId?: string
}
type Verdict = { block: true; reason: string } | undefined
type Handler = (event: ToolCall, ctx: unknown) => Promise<Verdict>

const SEND = 'holi google send --to ada@syv.ai --subject Hi'
const CONNECTOR = 'mcp__claude_ai_Gmail__send_message'

let dir: string
let sessionBin: string
let answeredBin: string
let select: ReturnType<typeof vi.fn<(text: string, options: string[]) => Promise<unknown>>>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "holi pi ask's first-"))
  sessionBin = join(dir, 'session')
  answeredBin = join(dir, 'answered', 'bin')
  for (const [bin, name] of [
    [sessionBin, 'session'],
    [answeredBin, 'answered'],
  ] as const) {
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'holi'), `#!/bin/sh\necho ${name}\n`, { mode: 0o755 })
  }
  select = vi.fn(async (_text, options) => options.at(-1))
})

afterEach(() => rm(dir, { recursive: true, force: true }))

async function load(gates: readonly ToolGate[] = googleToolGates): Promise<Handler> {
  const file = writeAskFirst(dir, join(dir, 'answered', 'pi'), answeredBin, gates)!
  const { default: extension } = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
    default: (pi: unknown) => void
  }
  let handler: Handler | undefined
  extension({ on: (_name: string, given: Handler) => (handler = given) })
  return handler!
}

const person = (more = {}) => ({ hasUI: true, mode: 'tui', ui: { select }, ...more })

async function ranAs(command: unknown): Promise<string> {
  const { stdout } = await promisify(execFile)('/bin/bash', ['-c', String(command)], {
    env: { PATH: [sessionBin, process.env.PATH].join(delimiter) },
  })
  return stdout.trim()
}

const gateSaying = (script: string): ToolGate[] => [{ ...googleToolGates[0]!, script }]

describe.skipIf(process.platform === 'win32')('a send from a Pi session', () => {
  it('runs with the answered credential once the person said yes, and asks each time', async () => {
    const onCall = await load()
    for (const times of [1, 2]) {
      const event = { toolName: 'bash', input: { command: SEND } }
      expect(await onCall(event, person())).toBeUndefined()
      expect(select).toHaveBeenCalledTimes(times)
      expect(select.mock.lastCall![0]).toContain('ada@syv.ai')
      expect(await ranAs(event.input.command)).toBe('answered')
    }
  })

  it.each([
    ['a no', async (_: string, options: string[]) => options[0]],
    ['a dismissed question', async () => undefined],
  ])('is blocked on %s', async (_name, answer) => {
    select.mockImplementation(answer)
    const event = { toolName: 'bash', input: { command: SEND } }
    expect(await (await load())(event, person())).toMatchObject({ block: true })
    expect(event.input.command).toBe(SEND)
  })

  it.each([
    ['print', { hasUI: false, mode: 'print' }],
    ['rpc', { mode: 'rpc' }],
    ['a Pi that does not say its mode', { mode: undefined }],
  ])('is blocked unasked in %s', async (_name, more) => {
    const event = { toolName: 'bash', input: { command: SEND } }
    expect(await (await load())(event, person(more))).toMatchObject({ block: true })
    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    ['does not ask about', undefined],
    ['fails on', 'process.exit(1)'],
    ['answers in an unknown way on', 'console.log("{}")'],
  ])('keeps the session credential for a command the gate %s', async (_name, script) => {
    const onCall = await load(script === undefined ? undefined : gateSaying(script))
    const event = { toolName: 'bash', input: { command: 'holi google agenda' } }
    expect(await onCall(event, person())).toBeUndefined()
    expect(select).not.toHaveBeenCalled()
    expect(await ranAs(event.input.command)).toBe('session')
  })

  it('asks about a mail connector, and blocks it when the gate fails', async () => {
    const event = { toolName: CONNECTOR, input: { to: 'ada@syv.ai' } }
    expect(await (await load())(event, person())).toBeUndefined()
    expect(select).toHaveBeenCalledTimes(1)
    const failing = await load(gateSaying('process.exit(1)'))
    expect(await failing(event, person())).toMatchObject({ block: true })
  })

  it('shows one question at a time, with what a nested call would run', async () => {
    let open = 0
    select.mockImplementation(async (_text, options) => {
      expect(++open).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 20))
      open--
      return options[0]
    })
    const onCall = await load()
    const nested = () => ({
      toolName: 'bash',
      input: { command: `${SEND} --attach a\u001b[2Jb.md` },
      parentToolCallId: 'c1',
    })
    await Promise.all([onCall(nested(), person()), onCall(nested(), person())])
    expect(select).toHaveBeenCalledTimes(2)
    expect(select.mock.lastCall![0]).toContain(SEND)
    expect(select.mock.lastCall![0]).not.toContain('\u001b')
  })
})
