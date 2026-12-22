import { describe, expect, it } from 'vitest'
import { createLiveSessions } from '../main/live-sessions'
import type { SessionSummary } from '../main/scheduler'

const session = (id: string, state: SessionSummary['state'] = 'working'): SessionSummary => ({
  id,
  name: id,
  state,
})

function setup() {
  const answers: Array<() => Promise<unknown>> = []
  let reads = 0
  let stopped = false
  const live = createLiveSessions({
    read: () => {
      reads++
      return (answers.shift() ?? (async () => null))()
    },
    stopped: () => stopped,
  })
  return {
    live,
    answers,
    reads: () => reads,
    stop: () => {
      stopped = true
    },
  }
}

describe('the session list an automation judges a run by', () => {
  it('is unknown until the agent answers with a list', async () => {
    const t = setup()
    t.answers.push(
      async () => {
        throw new Error('agent unavailable')
      },
      async () => null,
      async () => [session('a')],
    )
    expect(t.live.current()).toBeNull()
    await t.live.refresh()
    expect(t.live.current()).toBeNull()
    await t.live.refresh()
    expect(t.live.current()).toBeNull()
    await t.live.refresh()
    expect(t.live.current()).toEqual([session('a')])
  })

  it('asks the agent when an event arrives while it is unknown, instead of taking the event', async () => {
    const t = setup()
    t.live.hear([])
    expect(t.live.current()).toBeNull()
    expect(t.reads()).toBe(1)
    await t.live.refresh()
    expect(t.live.current()).toBeNull()
  })

  it('reads again when an event arrives during a read, so an older answer is not kept', async () => {
    const t = setup()
    let answer!: (list: unknown) => void
    t.answers.push(
      () => new Promise((resolve) => (answer = resolve)),
      async () => [session('a', 'idle')],
    )
    const reading = t.live.refresh()
    t.live.hear([session('a', 'idle')])
    answer([session('a')])
    await reading
    expect(t.reads()).toBe(2)
    expect(t.live.current()).toEqual([session('a', 'idle')])
  })

  it('takes each event once it is known', async () => {
    const t = setup()
    t.answers.push(async () => [session('a')])
    await t.live.refresh()
    t.live.hear([session('a', 'needs-you')])
    expect(t.live.current()).toEqual([session('a', 'needs-you')])
    expect(t.reads()).toBe(1)
  })

  it('drops an answer that lands after it stopped', async () => {
    const t = setup()
    t.answers.push(async () => [session('a')])
    const reading = t.live.refresh()
    t.stop()
    await reading
    expect(t.live.current()).toBeNull()
  })
})
