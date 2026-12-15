import { createServer } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBridgeServer } from '../../../main/bridge/server'
import { createClaudeTuiContext, observeClaudeIdentity } from './fixtures/claude-tui-context'

const startModelServer = createRequire(import.meta.url)(
  '../../../../../../scripts/claude-native-model.mjs',
).startModelServer as (options?: Record<string, unknown>) => Promise<{
  port: number
  server: ReturnType<typeof createServer>
  requests: Array<{ url: string; body?: unknown }>
}>
const now = Date.now()
const id = '123e4567-e89b-42d3-a456-426614174000'

describe('Claude context admission and cleanup', () => {
  const nativeOnly = it.skipIf(process.platform !== 'darwin')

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
            return { port: (server.address() as { port: number }).port, server, requests: [] }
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
  it('accepts a recent native hook identity for its exact working directory', () => {
    expect(
      observeClaudeIdentity(
        { event: 'SessionStart', sessionId: id, cwd: '/vault', observedAt: now },
        '/vault',
      )?.sessionId,
    ).toBe(id)
  })

  it('refuses stale or cross-directory identity instead of attributing it', () => {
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
