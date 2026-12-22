import { describe, expect, it } from 'vitest'
import { createLiveSessions } from '../main/live-sessions'
import type { SessionSummary } from '../main/scheduler'

const session = (id: string, state: SessionSummary['state'] = 'working'): SessionSummary => ({
  id,
  name: id,
  state,
})

function setup(...answers: Array<() => Promise<unknown>>) {
  return createLiveSessions({ read: () => (answers.shift() ?? (async () => null))() })
}

describe("the automations' view of the agent's sessions", () => {
  it('has nothing until the agent answers or publishes', async () => {
    const live = setup(
      async () => {
        throw new Error('agent unavailable')
      },
      async () => null,
      async () => ({ sessions: [session('a')], backgroundListed: false }),
    )
    expect(live.current()).toBeNull()
    await live.refresh()
    expect(live.current()).toBeNull()
    await live.refresh()
    expect(live.current()).toBeNull()
    await live.refresh()
    expect(live.current()).toEqual({ list: [session('a')], claudeListed: false })
  })

  it('takes every published list, and never counts one as a listing of Claude', async () => {
    const live = setup()
    live.hear([session('a')])
    expect(live.current()).toEqual({ list: [session('a')], claudeListed: false })
    live.hear([])
    expect(live.current()).toEqual({ list: [], claudeListed: false })
  })

  it('keeps a published list over an answer, and takes only the listing mark from the answer', async () => {
    let answer!: (value: unknown) => void
    const live = setup(() => new Promise((resolve) => (answer = resolve)))
    const reading = live.refresh()
    live.hear([session('a', 'idle')])
    answer({ sessions: [session('a')], backgroundListed: true })
    await reading
    expect(live.current()).toEqual({ list: [session('a', 'idle')], claudeListed: true })
  })

  it('keeps the listing mark once it has it', async () => {
    const live = setup(
      async () => ({ sessions: [], backgroundListed: true }),
      async () => ({ sessions: [], backgroundListed: false }),
    )
    await live.refresh()
    await live.refresh()
    expect(live.current()).toEqual({ list: [], claudeListed: true })
  })

  it('joins a read that is in flight', async () => {
    let reads = 0
    let answer!: (value: unknown) => void
    const live = createLiveSessions({
      read: () => {
        reads++
        return new Promise((resolve) => (answer = resolve))
      },
    })
    const first = live.refresh()
    const second = live.refresh()
    answer({ sessions: [], backgroundListed: true })
    await Promise.all([first, second])
    expect(reads).toBe(1)
  })
})
