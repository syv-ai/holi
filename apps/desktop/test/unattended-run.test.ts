import { describe, expect, it } from 'vitest'
import { RUN_DENY_RULES } from '@holi/shared'
import { launchUnattendedRun } from '../src/main/unattended-run'

async function launched(provider: string, allow?: readonly string[]) {
  const calls: { name: string; params: Record<string, unknown> }[] = []
  await launchUnattendedRun(
    async (name, params) => {
      calls.push({ name, params: params as Record<string, unknown> })
      return { ok: true, sessionId: 'job1' }
    },
    { name: 'Inbox', prompt: 'Go.', provider, ...(allow === undefined ? {} : { allow }) },
  )
  expect(calls).toHaveLength(1)
  return calls[0]!
}

describe('launchUnattendedRun', () => {
  it('denies a Claude Code run the agent surface, whatever it allows', async () => {
    for (const allow of [undefined, [], ['Edit(tilbud/**)']]) {
      const call = await launched('claude', allow)
      expect(call.name).toBe('agent.launch')
      expect(call.params['deny']).toEqual(RUN_DENY_RULES)
      expect(call.params['allow']).toEqual(allow)
    }
  })

  it('hands a Codex run its rules as a job, whose sandbox takes named folders only', async () => {
    const call = await launched('codex', ['Edit(tilbud/**)'])
    expect(call.name).toBe('agent.job')
    expect(call.params['allow']).toEqual(['Edit(tilbud/**)'])
  })

  it('passes Pi no rules, which it does not enforce', async () => {
    const call = await launched('pi', ['Edit(tilbud/**)'])
    expect(call.name).toBe('agent.launch')
    expect(call.params).not.toHaveProperty('allow')
    expect(call.params).not.toHaveProperty('deny')
  })
})
