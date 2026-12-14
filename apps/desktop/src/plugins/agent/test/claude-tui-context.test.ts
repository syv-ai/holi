import { createServer } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBridgeServer } from '../../../main/bridge/server'
import { createClaudeTuiContext, observeClaudeIdentity } from './fixtures/claude-tui-context'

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
    try {
      await expect(
        createClaudeTuiContext({
          root,
          bin: '/not-launched',
          bridge,
          remote: 'fixture/test',
          onOwned(value) {
            receipt = value
          },
          helpers: {
            async startModelServer() {
              server = createServer((_request, response) => response.end())
              await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
              return { port: (server.address() as { port: number }).port, server, requests: [] }
            },
            async startOwnedPty() {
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
