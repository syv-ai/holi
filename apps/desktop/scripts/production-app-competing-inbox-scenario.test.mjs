import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { runProductionAppCompetingInboxScenario } from './production-app-competing-inbox-scenario.mjs'

const remotes = ['example/alpha', 'example/beta']
const stopped = []
const active = new Map(remotes.map((remote) => [remote, `${remote}-session`]))
let alphaTerminalsFailed = false

test('cleanup stops both known sessions after one vault terminal discovery fails', async () => {
  const page = {
    async call(method) {
      if (method === 'Page.enable') throw new Error('primary page failure')
    },
    async evaluate(source) {
      return vm.runInNewContext(source, {
        window: {
          holi: {
            trpc: async ({ input }) => {
              const { remote, name, paramsJson } = input
              if (name === 'agent.sessions')
                return { ok: true, data: active.has(remote) ? [{ id: active.get(remote) }] : [] }
              if (name === 'agent.terminals') {
                if (remote === remotes[0] && !alphaTerminalsFailed) {
                  alphaTerminalsFailed = true
                  throw new Error('transient terminal inventory failure')
                }
                return { ok: true, data: [] }
              }
              if (name === 'agent.stop') {
                const { id } = JSON.parse(paramsJson)
                stopped.push(`${remote}:${id}`)
                active.delete(remote)
                return { ok: true, data: { ok: true } }
              }
              throw new Error(`unexpected capability ${name}`)
            },
          },
        },
      })
    },
  }
  const profile = {
    vaults: remotes.map((remote) => ({ remote })),
  }
  const result = {}

  await assert.rejects(
    runProductionAppCompetingInboxScenario({
      page,
      profile,
      native: { provider: 'codex' },
      inspector: { evaluate: async () => 1 },
      evidence: '/unused',
      signal: new AbortController().signal,
      root: '/unused',
      run: async () => ({ stdout: '' }),
      result,
      navigationDelay: { close: async () => {} },
    }),
    /primary page failure/u,
  )

  assert.deepEqual(
    new Set(stopped),
    new Set(remotes.map((remote) => `${remote}:${remote}-session`)),
  )
  assert.equal(result.cleanup.confirmed, false)
  assert.match(result.cleanup.error, /transient terminal inventory failure/u)
})
