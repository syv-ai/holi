import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createBridgeServer } from '../src/main/bridge/server'
import { createClaudeTuiContext } from '../src/plugins/agent/test/fixtures/claude-tui-context'
import { agentCapabilities } from '../src/plugins/agent/main/host/capabilities'
import {
  hasWorkspaceAndKeyConsent,
  hasClaudeSetupInputs,
} from './production-claude-setup-receipt.mjs'

async function launch(ctx, remote, prompt) {
  const capabilities = agentCapabilities({
    sessions: ctx.sessions,
    own: ctx.ptySessions,
    terminals: ctx.terminals,
    liveRemote: () => remote,
    providers: () => [ctx.provider],
    defaultProvider: async () => 'claude',
  })
  const capability = capabilities['agent.launch']
  const result = await capability.run(
    { remote, root: ctx.vault },
    capability.params({
      provider: 'claude',
      permissions: 'asking',
      name: 'Local background turn',
      prompt,
    }),
  )
  assert(result.ok, result.message)
  assert.match(result.sessionId, /^[0-9a-f]{8}$/)
  return result.sessionId
}

export async function run({ root, bin, setupConsent, signal, report }) {
  const bridge = createBridgeServer()
  const contexts = []
  try {
    await bridge.start()
    for (const name of ['alpha', 'beta']) {
      signal.throwIfAborted()
      const remote = 'fixture/' + name
      const ctx = await createClaudeTuiContext({
        root,
        bin,
        setupConsent,
        signal,
        remote,
        bridge,
        onOwned: (owner) => report.owners.push(owner),
      })
      contexts.push(ctx)
      const snapshot = ctx.snapshot()
      assert.equal(snapshot.executableVersion, '2.1.319 (Claude Code)')
      assert(hasWorkspaceAndKeyConsent(snapshot.setupConsent))
      assert(
        hasClaudeSetupInputs(
          snapshot.setupInputs,
          Buffer.from(snapshot.native.find((n) => n.kind === 'setup-consent').rawOutput, 'base64')
            .length,
        ),
      )
      console.log(
        remote,
        'workspace and synthetic key confirmed; direct and descendant network denial verified',
      )
    }
    const [ctx, other] = contexts
    const prompt = 'Acknowledge this local turn: ' + randomUUID()
    const job = await launch(ctx, 'fixture/alpha', prompt)
    const deadline = Date.now() + 30000
    for (;;) {
      signal.throwIfAborted()
      const row = (await ctx.listing()).find((row) => row.id === job)
      if (
        row?.pid &&
        row.sessionId &&
        ctx.model.streams.some((s) => s.completed) &&
        row.status === 'idle'
      ) {
        assert(
          ctx.identities.some(
            (h) =>
              h.event === 'SessionStart' &&
              h.sessionId === row.sessionId &&
              h.job === job &&
              h.pid === row.pid,
          ),
        )
        assert(ctx.model.requests.some((r) => JSON.stringify(r.body ?? {}).includes(prompt)))
        assert.deepEqual(await other.listing(), [])
        assert.equal(other.model.streams.length, 0)
        const turn = { job, conversation: row.sessionId, pid: row.pid, status: row.status }
        report.turns.push(turn)
        console.log('agent.launch', turn)
        break
      }
      assert(Date.now() < deadline, 'No completed local turn')
      await delay(250, undefined, { signal })
    }
  } finally {
    report.contexts = contexts.map((ctx) => ctx.snapshot())
    const results = await Promise.allSettled(contexts.map((ctx) => ctx.close()))
    await bridge.stop()
    assert.equal(bridge.port(), null)
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
}
