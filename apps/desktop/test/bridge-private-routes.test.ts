import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createBridgeServer, type BridgeServer } from '../src/main/bridge/server'
import type { Dispatch } from '../src/main/capabilities/dispatch'

const servers: BridgeServer[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop()
})

function post(port: number, path: string, headers: Record<string, string> = {}, body = '') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

describe('private bridge routes', () => {
  it('authenticates exact private routes independently of vault and machine credentials', async () => {
    const machineToken = 'f'.repeat(64)
    const server = createBridgeServer({
      log: () => {},
      cli: {
        dispatch: (() => Promise.resolve({ value: null, text: '' })) as unknown as Dispatch,
        commands: () => [],
        rootFor: async () => null,
        machine: { token: () => machineToken, resolveTarget: async () => null },
      },
    })
    servers.push(server)
    await server.start()
    const lease = server.privateRoute('/community/run', (body) => ({ status: 201, body }))
    const port = server.port()!
    const vaultToken = server.tokenForVault('owner/repo')
    expect(lease.token).toMatch(/^[0-9a-f]{64}$/)
    expect(
      await post(port, '/community/run', { 'x-holi-plugin-token': lease.token }, 'ok'),
    ).toEqual({ status: 201, body: 'ok' })
    for (const headers of [
      {},
      { 'x-holi-plugin-token': 'wrong' },
      { 'x-holi-cli-token': vaultToken },
      { 'x-holi-cli-token': machineToken },
    ])
      expect((await post(port, '/community/run', headers)).status).toBe(403)
    expect(
      (await post(port, '/community/other', { 'x-holi-plugin-token': lease.token })).status,
    ).toBe(403)
    expect((await post(port, `/community/run?t=${vaultToken}`)).status).toBe(403)
    expect(
      (
        await post(port, '/community/run', {
          'x-holi-plugin-token': lease.token,
          origin: 'http://localhost',
        })
      ).status,
    ).toBe(403)
    const options = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path: '/community/run', method: 'OPTIONS' },
        (res) => resolve(res.statusCode ?? 0),
      )
      req.on('error', reject)
      req.end()
    })
    expect(options).toBe(403)
    lease.dispose()
    expect(
      (await post(port, '/community/run', { 'x-holi-plugin-token': lease.token })).status,
    ).toBe(403)
  })

  it('revokes synchronously while a request body or handler is pending', async () => {
    const server = createBridgeServer({ log: () => {} })
    servers.push(server)
    await server.start()
    let entered!: () => void
    const started = new Promise<void>((resolve) => (entered = resolve))
    let finish!: () => void
    const pending = new Promise<void>((resolve) => (finish = resolve))
    const lease = server.privateRoute('/community/pending', async (_body, signal) => {
      entered()
      await pending
      return { status: signal.aborted ? 499 : 200, body: 'done' }
    })
    const response = post(
      server.port()!,
      '/community/pending',
      { 'x-holi-plugin-token': lease.token },
      'payload',
    )
    await started
    lease.dispose()
    finish()
    const result = await response
    expect([404, 499]).toContain(result.status)
  })
})
