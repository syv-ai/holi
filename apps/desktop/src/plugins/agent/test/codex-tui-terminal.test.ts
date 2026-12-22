import { afterEach, describe, expect, it } from 'vitest'
import { createCodexTuiTerminals } from './fixtures/codex-tui-terminal'

function fakeHandle(drained = true) {
  let output = Buffer.alloc(0)
  let finish!: () => void
  const exit = new Promise<void>((resolve) => {
    finish = resolve
  })
  const writes: string[] = []
  return {
    writes,
    handle: {
      get output() {
        return Buffer.from(output)
      },
      failure: undefined,
      nativeExit: undefined,
      async write(bytes: string) {
        writes.push(bytes)
      },
      async resize(columns: number, rows: number, canResize = () => true) {
        if (!canResize()) return null
        writes.push(`resize:${columns}x${rows}`)
        return { columns, rows }
      },
      waitForExit: () => exit,
      async close() {
        finish()
        return { drained }
      },
      emit(bytes: Uint8Array) {
        output = Buffer.concat([output, Buffer.from(bytes)])
      },
    },
  }
}
const adapters: ReturnType<typeof createCodexTuiTerminals>[] = []
afterEach(async () => {
  await Promise.allSettled(
    adapters.splice(0).flatMap((adapter) => adapter.list().map(({ id }) => adapter.close(id))),
  )
})
const args = { remote: 'a/b', cwd: '/vault', command: null, notInstalled: '', lease: () => true }

describe('Codex TUI terminal adapter', () => {
  it('uses distinct terminal identities across native fixture owners', async () => {
    const first = createCodexTuiTerminals({ launch: async () => fakeHandle().handle })
    const second = createCodexTuiTerminals({ launch: async () => fakeHandle().handle })
    adapters.push(first, second)
    const firstSession = first.open(args)
    const secondSession = second.open(args)
    if (!firstSession.ok || !secondSession.ok) throw new Error('Fixture terminal refused')

    expect(firstSession.id).not.toBe(secondSession.id)
    await first.close(firstSession.id)
    await second.close(secondSession.id)
  })

  it('includes newly received native output in a snapshot before its presentation tick', async () => {
    const fake = fakeHandle()
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    await terminals.attach(opened.id, args.lease, () => {})

    fake.handle.emit(Buffer.from('native startup acknowledged'))

    expect(terminals.snapshot(opened.id).output).toBe('native startup acknowledged')
  })

  it('keeps live output, answers split native queries and forwards only explicit human input', async () => {
    const fake = fakeHandle()
    const inputs: string[] = [],
      received: string[] = []
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open({
      ...args,
      onOutput: (text) => received.push(text),
      onInput: (text) => inputs.push(text),
    })
    if (!opened.ok) throw new Error(opened.message)
    fake.handle.emit(Buffer.from('\x1b[6'))
    await expect.poll(() => received.join('')).toBe('\x1b[6')
    fake.handle.emit(Buffer.from('n'))
    await expect.poll(() => fake.writes).toContain('\x1b[1;1R')
    expect(inputs).toEqual([])
    fake.handle.emit(Buffer.from([0xe2]))
    await new Promise((resolve) => setTimeout(resolve, 30))
    fake.handle.emit(Buffer.from([0x82, 0xac]))
    await expect.poll(() => received.join('')).toBe('\x1b[6n€')
    expect(terminals.list().map(({ id }) => id)).toContain(opened.id)
    await terminals.write(opened.id, '\x1b')
    expect(inputs).toEqual(['\x1b'])
    expect(fake.writes).toContain('\x1b')
    await terminals.close(opened.id)
    expect(terminals.snapshot(opened.id)).toMatchObject({
      output: '\x1b[6n€',
      inputs: ['\x1b'],
      receipt: { drained: true },
    })
    expect(terminals.list()).toEqual([])
  })

  it('attaches presentation to the owned PTY and detaches without closing it', async () => {
    const fake = fakeHandle()
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    fake.handle.emit(Buffer.from('existing'))
    await expect.poll(() => terminals.snapshot(opened.id).output).toBe('existing')

    const received: string[] = []
    const lease = () => true
    const attached = await terminals.attach(opened.id, lease, (data) => received.push(data))
    expect(attached?.output).toBe('existing')
    fake.handle.emit(Buffer.from('fresh'))
    await expect.poll(() => received.join('')).toBe('fresh')

    attached?.detach()
    const reattached = await terminals.attach(opened.id, lease, (data) => received.push(data))
    expect(reattached?.output).toBe('existingfresh')
    reattached?.detach()
    expect(fake.writes).toEqual([])
    expect(terminals.list().map(({ id }) => id)).toContain(opened.id)
    await terminals.write(opened.id, 'still-owned', lease)
    expect(fake.writes).toEqual(['still-owned'])
    await terminals.close(opened.id)
  })

  it('replays pending native output to the new presentation without a headless reply', async () => {
    const fake = fakeHandle()
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    fake.handle.emit(Buffer.from('native prompt \u001b[6'))

    const received: string[] = []
    const attached = await terminals.attach(
      opened.id,
      () => true,
      (data) => received.push(data),
    )
    expect(attached?.output).toContain('native prompt \u001b[6')
    expect(received).toEqual([])
    fake.handle.emit(Buffer.from('n'))
    await expect.poll(() => received.join('')).toBe('n')
    expect(fake.writes).toEqual([])

    fake.handle.emit(Buffer.from(' later'))
    await expect.poll(() => received.join('')).toBe('n later')
    expect(attached?.output + received.join('')).toContain('native prompt \u001b[6n later')
    expect(fake.writes).toEqual([])

    attached?.detach()
    await terminals.close(opened.id)
  })

  it('does not deliver output to a revoked or retired presentation', async () => {
    const fake = fakeHandle()
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    let active = true
    const received: string[] = []
    const attached = await terminals.attach(
      opened.id,
      () => active,
      (data) => received.push(data),
    )
    active = false
    fake.handle.emit(Buffer.from('revoked'))
    await expect.poll(() => terminals.snapshot(opened.id).output).toBe('revoked')
    expect(received).toEqual([])
    expect(attached).not.toBeNull()
    await terminals.close(opened.id)
    fake.handle.emit(Buffer.from('retired'))
    expect(received).toEqual([])
  })

  it('records consent only for the genuine folder-trust prompt', async () => {
    const fake = fakeHandle()
    const consents: string[] = []
    const terminals = createCodexTuiTerminals({
      launch: async () => fake.handle,
      fixtureConsent: async (_args, prompt) => {
        consents.push(prompt)
        return { root: '/disposable/vault', input: '\r' }
      },
    })
    adapters.push(terminals)
    const opened = terminals.open({ ...args, cwd: '/disposable/vault' })
    if (!opened.ok) throw new Error(opened.message)
    fake.handle.emit(Buffer.from('Trust this folder? 1. Trust and continue'))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(consents).toEqual([])
    fake.handle.emit(Buffer.from(' 2. Quit'))
    await expect.poll(() => fake.writes).toContain('\r')
    expect(consents).toEqual(['Trust this folder? 1. Trust and continue 2. Quit'])
    expect(terminals.snapshot(opened.id).fixtureConsents).toEqual([
      {
        prompt: 'Trust this folder? 1. Trust and continue 2. Quit',
        root: '/disposable/vault',
        input: '\r',
        outputOffset: expect.any(Number),
      },
    ])
    await terminals.close(opened.id)
  })

  it.each([1, 2])(
    'chooses trust all only after the genuine %i-hook review prompt',
    async (count) => {
      const fake = fakeHandle()
      const consents: string[] = []
      const terminals = createCodexTuiTerminals({
        launch: async () => fake.handle,
        fixtureConsent: async (_args, prompt) => {
          consents.push(prompt)
          return { root: '/disposable/vault', input: '\x1b[B\r' }
        },
      })
      adapters.push(terminals)
      const opened = terminals.open({ ...args, cwd: '/disposable/vault' })
      if (!opened.ok) throw new Error(opened.message)
      fake.handle.emit(
        Buffer.from(
          `Hooks \u001b[2;10Heed review ${count} hooks are new or changed. Hooks can run outside the sandbox after you trust them. 1. Review hooks 2. Trust all and continue 3. Continue without trusting (hooks won't run) enter confirm esc skip`,
        ),
      )
      await expect.poll(() => fake.writes).toEqual(['\x1b[B', '\r'])
      expect(consents).toEqual([
        "Hooks need review <count> hooks are new or changed. Hooks can run outside the sandbox after you trust them. 1. Review hooks 2. Trust all and continue 3. Continue without trusting (hooks won't run) enter confirm esc skip",
      ])
      expect(terminals.snapshot(opened.id).fixtureConsents).toEqual([
        {
          prompt: consents[0],
          root: '/disposable/vault',
          input: '\x1b[B\r',
          outputOffset: expect.any(Number),
        },
      ])
      await terminals.close(opened.id)
    },
  )

  it('resizes only for the current lease and acknowledges native geometry', async () => {
    const fake = fakeHandle()
    const geometry: Array<[number, number]> = []
    fake.handle.resize = async (columns, rows) => {
      geometry.push([columns, rows])
      return { columns, rows }
    }
    let active = true
    const lease = () => active
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open({ ...args, lease })
    if (!opened.ok) throw new Error(opened.message)

    await expect(terminals.resize(opened.id, 91, 37, lease)).resolves.toEqual({
      columns: 91,
      rows: 37,
    })
    active = false
    await expect(terminals.resize(opened.id, 120, 45, lease)).resolves.toBeNull()
    await expect(terminals.resize('retired', 120, 45, () => true)).resolves.toBeNull()
    expect(geometry).toEqual([[91, 37]])
    expect(terminals.snapshot(opened.id).inputs).toEqual([])
    await terminals.close(opened.id)
    await expect(terminals.resize(opened.id, 120, 45, lease)).resolves.toBeNull()
  })

  it('keeps writes and resizes in invocation order while launch is pending', async () => {
    const fake = fakeHandle()
    let resolve!: (handle: typeof fake.handle) => void
    const terminals = createCodexTuiTerminals({
      launch: () => new Promise((done) => (resolve = done)),
    })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    const first = terminals.write(opened.id, 'first')
    const resized = terminals.resize(opened.id, 100, 40, args.lease)
    const last = terminals.write(opened.id, 'last')
    resolve(fake.handle)
    await Promise.all([first, resized, last])
    expect(fake.writes).toEqual(['first', 'resize:100x40', 'last'])
    await terminals.close(opened.id)
  })

  it('holds later input until an earlier native resize is acknowledged', async () => {
    const fake = fakeHandle()
    let release!: () => void
    const acknowledgement = new Promise<void>((resolve) => {
      release = resolve
    })
    let received = false
    fake.handle.resize = async (columns, rows, canResize = () => true) => {
      received = true
      await acknowledgement
      if (!canResize()) return null
      fake.writes.push('resized')
      return { columns, rows }
    }
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    const resizing = terminals.resize(opened.id, 100, 40, args.lease)
    await expect.poll(() => received).toBe(true)
    const writing = terminals.write(opened.id, 'later')
    expect(fake.writes).toEqual([])
    release()
    await Promise.all([resizing, writing])
    expect(fake.writes).toEqual(['resized', 'later'])
  })

  it('refuses physical resize after claimant replacement during native readiness', async () => {
    const fake = fakeHandle()
    let release!: () => void
    const readiness = new Promise<void>((resolve) => {
      release = resolve
    })
    let received = false
    fake.handle.resize = async (columns, rows, canResize = () => true) => {
      received = true
      await readiness
      if (!canResize()) return null
      fake.writes.push('resized')
      return { columns, rows }
    }
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open(args)
    if (!opened.ok) throw new Error(opened.message)
    const resizing = terminals.resize(opened.id, 100, 40, args.lease)
    await expect.poll(() => received).toBe(true)
    const replacement = () => true
    expect(terminals.claim(opened.id, replacement)).toBe(true)
    release()
    await expect(resizing).resolves.toBeNull()
    expect(fake.writes).toEqual([])
    await expect(terminals.resize(opened.id, 90, 30, replacement)).resolves.toEqual({
      columns: 90,
      rows: 30,
    })
  })

  it('joins close during launch and refuses queued and late human input', async () => {
    const fake = fakeHandle()
    let resolve!: (handle: typeof fake.handle) => void
    const inputs: string[] = []
    const terminals = createCodexTuiTerminals({
      launch: () =>
        new Promise((done) => {
          resolve = done
        }),
    })
    adapters.push(terminals)
    const opened = terminals.open({ ...args, onInput: (text) => inputs.push(text) })
    if (!opened.ok) throw new Error(opened.message)
    const queued = terminals.write(opened.id, '\x1b')
    const queuedResize = terminals.resize(opened.id, 100, 40, args.lease)
    const closing = terminals.close(opened.id)
    resolve(fake.handle)
    await closing
    await queued
    await expect(queuedResize).resolves.toBeNull()
    await terminals.write(opened.id, '\x1b')
    expect(inputs).toEqual([])
    expect(fake.writes).toEqual([])
    expect(terminals.list()).toEqual([])
  })

  it('retains failed-launch ownership and a rejecting cleanup operation', async () => {
    let cleanup: Promise<void> | undefined
    const terminals = createCodexTuiTerminals({
      launch: async () => {
        throw new Error('launch failed')
      },
    })
    adapters.push(terminals)
    const opened = terminals.open({
      ...args,
      onStartupCleanup: (work) => {
        cleanup = work
        void work.catch(() => {})
      },
    })
    if (!opened.ok) throw new Error(opened.message)
    await expect.poll(() => cleanup !== undefined).toBe(true)
    await expect(cleanup).rejects.toThrow()
    await expect(terminals.close(opened.id)).rejects.toThrow()
    expect(terminals.list().map(({ id }) => id)).toContain(opened.id)
  })

  it('does not retire ownership without confirmed physical drainage', async () => {
    const fake = fakeHandle(false)
    let retired = false
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open({
      ...args,
      onRetired: () => {
        retired = true
      },
    })
    if (!opened.ok) throw new Error(opened.message)
    await expect(terminals.close(opened.id)).rejects.toThrow()
    expect(retired).toBe(false)
    expect(terminals.list().map(({ id }) => id)).toContain(opened.id)
  })

  it('refuses revoked input and preserves a newer presentation during stale discard', async () => {
    const fake = fakeHandle()
    let active = true
    const first = () => active
    const second = () => true
    const terminals = createCodexTuiTerminals({ launch: async () => fake.handle })
    adapters.push(terminals)
    const opened = terminals.open({ ...args, lease: first })
    if (!opened.ok) throw new Error(opened.message)
    const queued = terminals.write(opened.id, 'stale', first)
    active = false
    await queued
    expect(terminals.paste(opened.id, 'stale', first)).toBe(false)
    expect(fake.writes).toEqual([])
    expect(terminals.claim(opened.id, second)).toBe(true)
    expect(await terminals.discard(opened.id, first)).toBe(false)
    await terminals.write(opened.id, 'current', second)
    expect(fake.writes).toEqual(['current'])
    expect(await terminals.discard(opened.id, second)).toBe(true)
    expect(terminals.list()).toEqual([])
  })
})
