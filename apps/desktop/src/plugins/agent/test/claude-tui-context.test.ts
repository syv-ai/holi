import { execFileSync } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { createServer } from 'node:http'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBridgeServer } from '../../../main/bridge/server'
import {
  createClaudeTuiContext,
  admitClaudeIdentity,
  observeClaudeIdentity,
  processIdentity,
  snapshotWorkers,
} from './fixtures/claude-tui-context'

const startModelServer = createRequire(import.meta.url)(
  '../../../../../../scripts/claude-native-model.mjs',
).startModelServer as (options?: Record<string, unknown>) => Promise<{
  port: number
  server: ReturnType<typeof createServer>
  requestCount: number
  requests: Array<{ method: string; url: string; body?: unknown; status?: number }>
}>
const id = '123e4567-e89b-42d3-a456-426614174000'

describe('Claude context admission and cleanup', () => {
  const nativeOnly = it.skipIf(process.platform !== 'darwin')

  nativeOnly(
    'keeps the worker start and command separate under a Danish locale',
    ({ onTestFinished }) => {
      const locale = process.env.LC_ALL
      onTestFinished(() => {
        if (locale === undefined) delete process.env.LC_ALL
        else process.env.LC_ALL = locale
      })
      process.env.LC_ALL = 'da_DK.UTF-8'
      const field = (name: string) =>
        execFileSync('/bin/ps', ['-ww', '-p', String(process.pid), '-o', name], {
          encoding: 'utf8',
          env: { ...process.env, LC_ALL: 'C' },
        }).trim()
      expect(processIdentity(process.pid)).toEqual({
        pid: process.pid,
        started: field('lstart='),
        command: field('command='),
      })
      expect(process.env.LC_ALL).toBe('da_DK.UTF-8')
    },
  )

  nativeOnly('retains the old worker but marks only the current generation present', () => {
    const current = processIdentity(process.pid)
    if (!current) throw new Error('Missing test process')
    const previous = { ...current, started: 'Sun Dec  1 11:10:33 2024' }
    expect(snapshotWorkers([previous, current])).toEqual([
      { ...previous, present: false },
      { ...current, present: true },
    ])
  })

  nativeOnly('cleans the real model server when native allocation refuses', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-context-test-'))
    const bridge = createBridgeServer()
    await bridge.start()
    const before = await readdir(root)
    let receipt: { directory: string | null; removed: boolean; nativeDrained: boolean } | undefined
    let server: ReturnType<typeof createServer> | undefined
    let nativeModel: Awaited<ReturnType<typeof startModelServer>> | undefined
    try {
      await expect(
        createClaudeTuiContext({
          root,
          bin: '/not-launched',
          bridge,
          remote: 'fixture/test',
          responseScenario: 'bash-tool-use',
          onOwned(value) {
            receipt = value
          },
          helpers: {
            async startModelServer(options) {
              const model = await startModelServer(options)
              nativeModel = model
              server = model.server
              return model
            },
            async startOwnedPty() {
              if (!nativeModel) throw new Error('Model server was not started')
              const modelUrl = 'http://127.0.0.1:' + nativeModel.port
              const response = await fetch(modelUrl + '/v1/messages', {
                method: 'POST',
                body: JSON.stringify({
                  model: 'fixture',
                  system: 'Selected context: vault note alpha',
                  messages: [{ role: 'user', content: 'Use selected context' }],
                }),
              })
              expect(response.status).toBe(200)
              const events = (await response.text())
                .trim()
                .split(/\n\n/)
                .map((frame) => JSON.parse(frame.match(/^data: (.+)$/m)![1]!))
              expect(
                events.find((event) => event.type === 'content_block_start').content_block,
              ).toMatchObject({ type: 'tool_use', name: 'Bash' })
              expect(events.find((event) => event.type === 'message_delta').delta.stop_reason).toBe(
                'tool_use',
              )
              expect(
                (nativeModel?.requests[0]?.body as { system?: string } | undefined)?.system,
              ).toBe('Selected context: vault note alpha')
              throw new Error('allocation refused before spawn')
            },
          },
        }),
      ).rejects.toThrow('allocation refused before spawn')
      expect(server?.listening).toBe(false)
      expect(receipt?.removed).toBe(true)
      expect(receipt?.directory).toBeTruthy()
      expect(await readdir(root)).toEqual(before)
    } finally {
      await bridge.stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  nativeOnly('cancels model acquisition before any native allocation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-context-cancel-'))
    const before = await readdir(root)
    const bridge = createBridgeServer()
    await bridge.start()
    const controller = new AbortController()
    let release!: () => void
    let server: ReturnType<typeof createServer> | undefined
    let receipt: { directory: string | null; removed: boolean; nativeDrained: boolean } | undefined
    let nativeBirths = 0
    try {
      const setup = createClaudeTuiContext({
        root,
        bin: '/not-launched',
        bridge,
        remote: 'fixture/test',
        onOwned(value) {
          receipt = value
        },
        signal: controller.signal,
        helpers: {
          async startModelServer() {
            server = createServer((_request, response) => response.end())
            await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
            await new Promise<void>((resolve) => {
              release = resolve
            })
            return {
              port: (server.address() as { port: number }).port,
              server,
              requestCount: 0,
              requests: [],
            }
          },
          async startOwnedPty() {
            nativeBirths++
            throw new Error('unexpected native birth')
          },
        },
      })
      while (!release) await new Promise((resolve) => setTimeout(resolve, 1))
      controller.abort(new Error('cancelled'))
      release()
      await expect(setup).rejects.toThrow('cancelled')
      expect(nativeBirths).toBe(0)
      expect(server?.listening).toBe(false)
      expect(receipt?.removed).toBe(true)
      expect(await readdir(root)).toEqual(before)
    } finally {
      await bridge.stop()
      await rm(root, { recursive: true, force: true })
    }
  })

  const outcomes = {
    consented: 'daemon allocation refused',
    cancelled: 'setup cancelled',
    'wrong-key': 'API-key selector',
    'unexpected-request': 'Unexpected request before native trust selection',
    'shutdown-request': 'Unexpected request during native setup consent',
    'shutdown-unlogged': expect.objectContaining({
      errors: [
        new Error('Unexpected request during native setup consent'),
        expect.any(AggregateError),
      ],
    }),
    'unlogged-request': expect.objectContaining({
      errors: [
        new Error('Unexpected request before native trust selection'),
        expect.any(AggregateError),
      ],
    }),
    containment: 'Loopback-only containment was not physically established',
    version: 'Native Claude version observation failed',
    'version-conflict': 'Native Claude version observation failed',
    'consent-not-started': 'Native setup consent PTY failed',
    'setup-consent': 'Native setup consent PTY failed',
  }
  for (const [scenario, outcome] of Object.entries(outcomes)) {
    nativeOnly(`owns setup consent and cleans up after ${scenario}`, async () => {
      const stage =
        scenario === 'version-conflict'
          ? 'version'
          : scenario === 'consent-not-started'
            ? 'setup-consent'
            : scenario
      const fault =
        scenario === 'version-conflict'
          ? { nativeExit: { code: 0, signal: 'SIGTERM' } }
          : scenario === 'consent-not-started'
            ? { started: false }
            : { failure: '' }
      const root = await mkdtemp(join(tmpdir(), 'claude-context-consent-'))
      const bridge = createBridgeServer()
      await bridge.start()
      const controller = new AbortController()
      const retain = scenario === 'consented'
      let owner:
        | {
            directory: string | null
            removed: boolean
            nativeDrained: boolean
            diagnostics?: unknown
          }
        | undefined
      let model: Awaited<ReturnType<typeof startModelServer>> | undefined
      const deliveries: string[] = []
      const handles: Array<{ closed: boolean }> = []
      const clear = '\x1b[2J\x1b[H'
      const workspace = (yes: boolean) =>
        clear +
        'Quick safety check: Is this a project you created or one you trust?\r\n' +
        (yes
          ? '  No, exit\r\n❯ Yes, I trust this folder\r\n'
          : '❯ No, exit\r\n  Yes, I trust this folder\r\n')
      const api = (yes: boolean) =>
        clear +
        'Detected a custom API key in your environment\r\n' +
        'ANTHROPIC_API_KEY: sk-ant-...' +
        (scenario === 'wrong-key'
          ? 'a-different-key-value'
          : 'synthetic-local-fixture-not-a-credential'.slice(-20)) +
        '\r\nDo you want to use this API key?\r\n' +
        (yes ? '❯ Yes\r\n  No (recommended)\r\n' : '  Yes\r\n❯ No (recommended)\r\n') +
        'Enter to confirm · Esc to cancel\r\n'
      try {
        await expect(
          createClaudeTuiContext({
            root,
            bin: '/not-launched',
            bridge,
            remote: 'fixture/test',
            setupConsent: 'workspace-and-synthetic-api-key',
            theme: 'light',
            responseScenario: 'bash-tool-use',
            signal: controller.signal,
            retainDirectoryOnClose: retain,
            onOwned(value) {
              owner = value
            },
            helpers: {
              async startModelServer(options) {
                model = await startModelServer(options)
                return model
              },
              async startOwnedPty(options) {
                const args = options.args as string[]
                const env = options.env as Record<string, string>
                expect(options.cwd).toBe(join(owner!.directory!, 'vault'))
                expect(env.HOME).toBe(join(owner!.directory!, 'home'))
                expect(env.ANTHROPIC_API_KEY).toBe('synthetic-local-fixture-not-a-credential')
                const config = JSON.parse(
                  await readFile(join(env.CLAUDE_CONFIG_DIR!, '.claude.json'), 'utf8'),
                )
                expect(config.theme).toBe('light')
                expect(config.projects).toBeUndefined()
                if (args.includes('daemon')) {
                  expect(handles.every((handle) => handle.closed)).toBe(true)
                  const settings = JSON.parse(
                    await readFile(join(options.cwd as string, '.claude/settings.json'), 'utf8'),
                  )
                  expect(settings.permissions.ask).toContain('Bash')
                  expect(settings.permissions.deny).not.toContain('Bash')
                  throw new Error('daemon allocation refused')
                }
                const probe = args.includes('-e')
                const version = args.includes('--version')
                const kind = probe ? 'containment' : version ? 'version' : 'setup-consent'
                if (probe || (!version && scenario === 'unexpected-request')) {
                  await fetch('http://127.0.0.1:' + model!.port + '/probe')
                  await fetch('http://127.0.0.1:' + model!.port + '/probe')
                }
                const oversizedRequest = async () => {
                  const response = await fetch('http://127.0.0.1:' + model!.port + '/v1/messages', {
                    method: 'POST',
                    body: 'x'.repeat(2_000_001),
                  })
                  await response.text()
                  expect(response.status).toBe(500)
                }
                if (kind === 'setup-consent' && scenario === 'unlogged-request')
                  await oversizedRequest()
                const handle = {
                  closed: false,
                  output: Buffer.from(
                    probe
                      ? '{"direct":{"loopback":404,"denied":"EPERM"},"descendant":{"loopback":404,"denied":"EPERM"},"childExit":0}'
                      : version
                        ? '2.1.319 (Claude Code)\r\n'
                        : workspace(false) + '\x1b[?u\x1b[c\x1b[>0q',
                  ),
                  async write(text: string) {
                    if (this.closed) throw new Error('write after close')
                    deliveries.push(text)
                    let repaint = ''
                    if (text.includes('holi-fixture(1)')) {
                      if (scenario === 'cancelled') controller.abort(new Error('setup cancelled'))
                      repaint = '\x1b[>4;2m'
                    } else if (text === '\x1b[B') repaint = workspace(true)
                    else if (text === '\x1b[A') repaint = api(true)
                    else if (text === '\r')
                      repaint =
                        deliveries.filter((value) => value === '\r').length === 1
                          ? api(false)
                          : clear + 'Native editor ready\r\n'
                    this.output = Buffer.concat([this.output, Buffer.from(repaint)])
                  },
                  async waitForExit() {
                    return { code: 0, signal: null }
                  },
                  async close() {
                    await access(owner!.directory!)
                    if (!this.closed && kind === 'setup-consent') {
                      if (scenario === 'shutdown-request')
                        await fetch('http://127.0.0.1:' + model!.port + '/probe')
                      if (scenario === 'shutdown-unlogged') await oversizedRequest()
                    }
                    this.closed = true
                    return { drained: true, ...(kind === stage && fault) }
                  },
                }
                handles.push(handle)
                return handle
              },
            },
          }),
        ).rejects.toThrow(outcome)
        const stages = ['containment', 'version', 'setup-consent']
        if (stages.includes(stage)) {
          expect(owner!.diagnostics).toMatchObject({
            native: stages.slice(0, stages.indexOf(stage) + 1).map((kind) => ({
              kind,
              receipt: { drained: true, ...(kind === stage && fault) },
            })),
          })
        }
        expect(handles.every((handle) => handle.closed)).toBe(true)
        expect(model!.server.listening).toBe(false)
        expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
        if (scenario.startsWith('shutdown-')) {
          expect(owner!.diagnostics).toMatchObject({ setupConsent: { apiKeyApproved: true } })
        }
        if (scenario === 'shutdown-request') {
          expect(model!.requestCount).toBe(3)
          expect(model!.requests).toHaveLength(3)
        }
        if (scenario === 'unlogged-request' || scenario === 'shutdown-unlogged') {
          if (scenario === 'unlogged-request') expect(deliveries).toEqual([])
          expect(model!.requestCount).toBe(3)
          expect(model!.requests).toHaveLength(2)
          expect(owner!.nativeDrained).toBe(false)
          expect(owner!.removed).toBe(false)
          return
        }
        expect(owner!.nativeDrained).toBe(true)
        expect(owner!.removed).toBe(!retain)
        expect(deliveries.filter((text) => text === '\r')).toHaveLength(
          scenario === 'consented' || stage === 'setup-consent' || scenario === 'shutdown-request'
            ? 2
            : scenario === 'wrong-key'
              ? 1
              : 0,
        )
        if (scenario === 'consented') {
          expect(owner!.diagnostics).toMatchObject({
            setupConsent: {
              confirmed: true,
              apiKeyApproved: true,
              progressedBeyondApiKeyConsent: true,
            },
            executableVersion: '2.1.319 (Claude Code)',
            setupInputs: expect.arrayContaining([
              expect.objectContaining({
                action: 'confirm-native-api-key-consent',
                bytes: [13],
                delivery: 'delivered',
              }),
            ]),
          })
          await access(owner!.directory!)
        } else expect(await readdir(root)).toEqual([])
      } finally {
        await bridge.stop()
        await rm(root, { recursive: true, force: true })
      }
    })
  }

  for (const fault of [
    'missing-direct',
    'incomplete-direct',
    'bad-direct-loopback',
    'bad-direct-denial',
    'missing-descendant',
    'bad-descendant-loopback',
    'bad-descendant-denial',
    'child-exit-failure',
    'probe-exit-failure',
    'probe-signalled',
    'probe-close-conflict',
    'probe-not-started',
    'malformed-drainage',
    'missing-model-observations',
    'one-model-observation',
    'post-probe',
    'extra-request',
    'undrained-probe',
  ] as const) {
    nativeOnly(
      `refuses ${fault} containment before Claude admission and cleans owned resources`,
      async () => {
        const root = await mkdtemp(join(tmpdir(), 'claude-context-containment-'))
        const bridge = createBridgeServer()
        await bridge.start()
        const controller = new AbortController()
        let owner:
          { directory: string | null; removed: boolean; nativeDrained: boolean } | undefined
        let model: Awaited<ReturnType<typeof startModelServer>> | undefined
        let claudeAdmissions = 0
        let closed = false
        const proof: {
          direct?: { loopback: number; denied?: string }
          descendant?: { loopback: number; denied: string }
          childExit: number
        } = {
          direct: { loopback: 404, denied: 'EPERM' },
          descendant: { loopback: 404, denied: 'EPERM' },
          childExit: 0,
        }
        if (fault === 'missing-direct') delete proof.direct
        if (fault === 'incomplete-direct') delete proof.direct!.denied
        if (fault === 'bad-direct-loopback') proof.direct!.loopback = 200
        if (fault === 'bad-direct-denial') proof.direct!.denied = 'TIMEOUT'
        if (fault === 'missing-descendant') delete proof.descendant
        if (fault === 'bad-descendant-loopback') proof.descendant!.loopback = 200
        if (fault === 'bad-descendant-denial') proof.descendant!.denied = 'ECONNREFUSED'
        if (fault === 'child-exit-failure') proof.childExit = 2
        try {
          const admission = createClaudeTuiContext({
            root,
            bin: '/not-launched',
            bridge,
            remote: 'fixture/test',
            signal: controller.signal,
            onOwned(value) {
              owner = value
            },
            helpers: {
              async startModelServer(options) {
                model = await startModelServer(options)
                return model
              },
              async startOwnedPty(options) {
                if (!(options.args as string[]).includes('-e')) {
                  claudeAdmissions++
                  throw new Error('Claude must not be admitted')
                }
                const observations =
                  fault === 'missing-model-observations'
                    ? 0
                    : fault === 'one-model-observation'
                      ? 1
                      : 2
                for (let index = 0; index < observations; index++) {
                  const response = await fetch('http://127.0.0.1:' + model!.port + '/probe', {
                    method: fault === 'post-probe' && index === 1 ? 'POST' : 'GET',
                  })
                  expect(response.status).toBe(404)
                  await response.text()
                }
                if (fault === 'extra-request') {
                  const response = await fetch('http://127.0.0.1:' + model!.port + '/other')
                  await response.text()
                }
                return {
                  output: Buffer.from(JSON.stringify(proof)),
                  async write() {
                    throw new Error('Containment probe accepts no input')
                  },
                  async waitForExit() {
                    return {
                      code: fault === 'probe-exit-failure' ? 2 : 0,
                      signal: fault === 'probe-signalled' ? 'SIGTERM' : null,
                    }
                  },
                  async close() {
                    closed = true
                    return {
                      drained:
                        fault === 'malformed-drainage'
                          ? ('yes' as unknown as boolean)
                          : fault !== 'undrained-probe',
                      ...(fault === 'probe-close-conflict' && {
                        nativeExit: { code: 2, signal: null },
                      }),
                      ...(fault === 'probe-not-started' && { started: false }),
                    }
                  },
                }
              },
            },
          })
          if (fault === 'undrained-probe' || fault === 'malformed-drainage') {
            const error = await admission.catch((error: unknown) => error)
            expect(error).toBeInstanceOf(AggregateError)
            expect((error as AggregateError).errors[0]).toMatchObject({
              message: 'Loopback-only containment was not physically established',
            })
            expect(owner!.nativeDrained).toBe(false)
            expect(owner!.removed).toBe(false)
          } else {
            await expect(admission).rejects.toThrow(
              'Loopback-only containment was not physically established',
            )
            expect(owner!.nativeDrained).toBe(true)
            expect(owner!.removed).toBe(true)
            expect(await readdir(root)).toEqual([])
          }
          expect(claudeAdmissions).toBe(0)
          expect(closed).toBe(true)
          expect(model!.server.listening).toBe(false)
          expect(
            await new Promise<number>((resolve, reject) => {
              model!.server.getConnections((error, count) =>
                error ? reject(error) : resolve(count),
              )
            }),
          ).toBe(0)
          expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
        } finally {
          await bridge.stop()
          await rm(root, { recursive: true, force: true })
        }
      },
    )
  }

  it('rejects unsupported response scenarios before acquiring resources', async () => {
    const acquired: string[] = []
    const bridge = createBridgeServer()
    await expect(
      createClaudeTuiContext({
        root: tmpdir(),
        bin: '/unused',
        bridge,
        remote: 'fixture/test',
        onOwned() {},
        responseScenario: 'unsupported' as never,
        helpers: {
          async startModelServer() {
            acquired.push('model')
            throw new Error('unexpected')
          },
          async startOwnedPty() {
            acquired.push('native')
            throw new Error('unexpected')
          },
        },
      }),
    ).rejects.toThrow('Unknown response scenario')
    expect(acquired).toEqual([])
  })

  it('rejects unsafe and pre-aborted admission without acquiring resources', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const acquired: string[] = []
    const bridge = createBridgeServer()
    await expect(
      createClaudeTuiContext({
        root: tmpdir(),
        bin: '/unused',
        bridge,
        remote: 'github/unsafe',
        onOwned() {},
        signal: controller.signal,
        helpers: {
          async startModelServer() {
            acquired.push('model')
            throw new Error('unexpected')
          },
          async startOwnedPty() {
            acquired.push('native')
            throw new Error('unexpected')
          },
        },
      }),
    ).rejects.toThrow()
    expect(acquired).toEqual([])
  })
})

describe('Claude native identity observations', () => {
  it('records only the generation admitted by the hook process lookup', () => {
    const admitted = {
      event: 'SessionStart' as const,
      sessionId: id,
      cwd: '/vault',
      observedAt: Date.now(),
      pid: 4321,
    }
    const identities: (typeof admitted)[] = []
    const workers: Array<{ pid: number; started: string; command: string }> = []
    const generations = [
      { pid: 4321, started: 'first', command: 'claude-hook' },
      { pid: 4321, started: 'replacement', command: 'other-process' },
    ]
    const lookup = () => generations.shift() ?? null

    expect(admitClaudeIdentity(admitted, identities, workers, lookup)).toBe(true)
    expect(workers).toEqual([{ pid: 4321, started: 'first', command: 'claude-hook' }])
    expect(identities).toEqual([admitted])
    expect(admitClaudeIdentity(admitted, identities, workers, lookup)).toBe(true)
    expect(admitClaudeIdentity(admitted, identities, workers, lookup)).toBe(false)
    expect(identities).toEqual([admitted, admitted])
    expect(workers.map((worker) => worker.started)).toEqual(['first', 'replacement'])
  })

  it('accepts a recent native hook identity for its exact working directory', () => {
    const now = Date.now()
    expect(
      observeClaudeIdentity(
        { event: 'SessionStart', sessionId: id, cwd: '/vault', observedAt: now },
        '/vault',
      )?.sessionId,
    ).toBe(id)
  })

  it.each(['SessionStart', 'UserPromptSubmit'])('rejects non-string %s session IDs', (event) => {
    for (const sessionId of [[id], { toString: null }]) {
      const payload = JSON.stringify({ event, sessionId, cwd: '/vault', observedAt: Date.now() })
      expect(observeClaudeIdentity(JSON.parse(payload), '/vault')).toBeNull()
    }
  })

  it('refuses stale or cross-directory identity instead of attributing it', () => {
    const now = Date.now()
    expect(
      observeClaudeIdentity(
        { event: 'UserPromptSubmit', sessionId: id, cwd: '/other', observedAt: now },
        '/vault',
      ),
    ).toBeNull()
    expect(
      observeClaudeIdentity(
        { event: 'SessionStart', sessionId: id, cwd: '/vault', observedAt: now - 60_000 },
        '/vault',
      ),
    ).toBeNull()
  })
})
