import { describe, expect, it } from 'vitest'
import { observeClaudeIdentity } from './fixtures/claude-tui-context'

const now = Date.now()
const id = '123e4567-e89b-42d3-a456-426614174000'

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
