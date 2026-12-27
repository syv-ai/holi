import assert from 'node:assert/strict'
import test from 'node:test'
import { runProductionClaudeBackgroundScenario } from './production-app-claude-background-scenario.mjs'

test('Claude background scenario rejects an unknown physical banner target before setup', async () => {
  await assert.rejects(
    runProductionClaudeBackgroundScenario({ bannerTarget: 'missing' }),
    /invalid.*banner|unknown.*banner|false|assert/i,
  )
})

test('Claude background scenario does not accept a non-Claude provider', async () => {
  await assert.rejects(
    runProductionClaudeBackgroundScenario({
      bannerTarget: 'live',
      page: {},
      inspector: {},
      profile: {},
      native: { provider: 'codex' },
      desktop: {},
      result: {},
      run() {},
      completion: { provider: 'claude', hold: true, turns: [{ prompt: 'fixture' }] },
    }),
    /Claude|provider/i,
  )
})
