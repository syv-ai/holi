import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SETTINGS_LOCAL_FILE } from '@holi/shared'
import { A, B, rig, adapters, deferred } from './activation-fixture'

import { describe, expect, it, vi } from 'vitest'

function launchScout() {
  const reports = new Map<string, string>()
  adapters.run.mockImplementation(async (_bin, args, { cwd }) => {
    if (!args.includes('--bg')) return '[]'
    const settings = args[args.indexOf('--settings') + 1]!
    const { env } = JSON.parse(await readFile(settings, 'utf8'))
    reports.set(cwd, env.HOLI_REPORT_TOKEN)
    return 'backgrounded · abc12345 · Scout'
  })
  return reports
}

describe('automation and Holi activation contexts', () => {
  it('requires a revision for edits but not for creation', async () => {
    const { enter, call } = await rig(undefined, undefined, true)
    await enter(A)
    const draft = { name: 'Digest', crons: ['0 * * * *'], prompt: 'Read.' }
    const schedule = (await call(A, 'schedules.save', { draft })) as {
      path: string
      revision: string
    }
    const holi = (await call(A, 'holis.create', { name: 'Scout' })) as {
      path: string
      revision: string
    }
    const edit = { path: schedule.path, draft: { ...draft, prompt: 'Summarise.' } }
    const rename = { holi: holi.path, edits: { name: 'Reader' } }
    await expect(call(A, 'schedules.save', edit)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(call(A, 'holis.update', rename)).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(await call(A, 'schedules.save', { ...edit, revision: schedule.revision })).toMatchObject(
      { prompt: edit.draft.prompt },
    )
    expect(await call(A, 'holis.update', { ...rename, revision: holi.revision })).toMatchObject({
      name: rename.edits.name,
    })
  })

  it('holds repeated runs through unreadable listings until a fresh answer', async () => {
    const { enter, call, machineCall, roots } = await rig(undefined, undefined, true, {
      retainedContexts: true,
    })
    await enter(A)
    const saved = (await call(A, 'schedules.save', {
      draft: { name: 'Digest', crons: ['0 * * * *'], prompt: 'Read.' },
    })) as { path: string; fingerprint: string }
    await call(A, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    let launches = 0
    let rows: unknown[] = []
    adapters.run.mockImplementation(async (_bin, args) => {
      if (args.includes('--bg')) {
        launches++
        rows = [{ kind: 'unexpected' }]
        return 'backgrounded · abc12345 · Digest'
      }
      return JSON.stringify(rows)
    })
    const run = () => call(A, 'schedules.run', { schedule: saved.path })
    const cli = () => machineCall(A, 'schedules', 'run', 'digest')
    const first = await cli()
    const second = await cli()
    expect(first.body).toContain('abc12345')
    expect(second.body).toMatch(/skipped/)
    expect(await run()).toMatchObject({ outcome: 'skipped' })
    rows = [{ kind: 'background', id: 'abc12345', cwd: roots[A], pid: process.pid, status: 'busy' }]
    expect(await run()).toMatchObject({ outcome: 'skipped' })
    expect(launches).toBe(1)
    rows = []
    expect(await run()).toMatchObject({ outcome: 'started' })
    expect(launches).toBe(2)
  })

  it('does not authorize a public review fingerprint copied into either approval file', async () => {
    const { enter, call, userData } = await rig(undefined, undefined, true)
    await enter(A)
    const holi = (await call(A, 'holis.create', { name: 'Scout' })) as {
      id: string
      path: string
      fingerprint: string
    }
    await call(A, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
    const schedule = (await call(A, 'schedules.save', {
      draft: { name: 'Check', crons: ['0 9 * * *'], prompt: 'Check.', allow: [] },
    })) as { path: string; fingerprint: string }
    await call(A, 'schedules.enable', {
      schedule: schedule.path,
      fingerprint: schedule.fingerprint,
    })
    for (const [file, entry] of [
      ['holis.json', holi],
      ['schedules.json', schedule],
    ] as const) {
      const target = join(userData, file)
      const state = JSON.parse(await readFile(target, 'utf8'))
      state[A][entry.path].approved = entry.fingerprint
      await writeFile(target, JSON.stringify(state))
    }
    expect(await call(A, 'holis.list')).toMatchObject([{ status: 'changed' }])
    expect(await call(A, 'schedules.list')).toMatchObject({ schedules: [{ status: 'changed' }] })
  })
  it('keeps real capability dispatch scoped to the selected vault and denies CLI approval', async () => {
    const { enter, call, capabilities, roots, setActive } = await rig(undefined, undefined, true)

    await enter(A)
    await enter(B)

    expect(roots[A]).not.toBe(roots[B])
    expect(await call(B, 'agent.inbox')).toMatchObject({ entries: [] })

    setActive(A)
    expect(await call(A, 'agent.inbox')).toMatchObject({ entries: [] })

    await expect(
      capabilities.dispatch({
        door: 'cli',
        remote: A,
        name: 'holis.approve',
        params: { holi: 'proposal', fingerprint: 'untrusted' },
      }),
    ).rejects.toThrow()
  })

  it('retains independently approved Holi contexts across activation lifecycle', async () => {
    const { enter, call, machineCall, runCall, reportCall, roots, stopRemote } = await rig(
      undefined,
      undefined,
      true,
      { retainedContexts: true },
    )
    const create = (remote: typeof A | typeof B) =>
      call(remote, 'holis.create', { name: 'Scout', allow: ['Read(note.md)'] })
    const holis = new Map<typeof A | typeof B, { id: string; fingerprint: string }>()

    await enter(A)
    await enter(B)
    for (const remote of [A, B] as const) {
      const result = await create(remote)
      expect(result).toMatchObject({ status: 'new' })
      holis.set(remote, result as { id: string; fingerprint: string })
    }
    const a = holis.get(A)!
    const b = holis.get(B)!
    expect(a.id).toBe(b.id)
    expect(a.fingerprint).toBe(b.fingerprint)

    await expect(call(A, 'holis.send', { holi: a.id, path: 'note.md' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await call(A, 'holis.approve', { holi: a.id, fingerprint: a.fingerprint })
    await expect(call(B, 'holis.send', { holi: b.id, path: 'note.md' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await call(B, 'holis.approve', { holi: b.id, fingerprint: b.fingerprint })

    const reports = launchScout()
    await writeVaultNote(roots[A], 'A')
    await writeVaultNote(roots[B], 'B')
    const [sentA, sentB] = await Promise.all([
      call(A, 'holis.send', { holi: a.id, path: 'note.md' }),
      call(B, 'holis.send', { holi: b.id, path: 'note.md' }),
    ])
    expect(sentA).toEqual({ sessionId: 'abc12345' })
    const job = (sentA as { sessionId: string }).sessionId
    expect(sentB).toEqual({ sessionId: 'abc12345' })

    await Promise.all(
      (
        [
          [A, a, 'fact A'],
          [B, b, 'fact B'],
        ] as const
      ).map(async ([remote, definition, fact]) => {
        const report = await reportCall(
          remote,
          job,
          reports.get(roots[remote])!,
          definition.id,
          `report ${fact}`,
        )
        expect(report.status).toBe(200)
        const remembered = await runCall(remote, job, 'holis', 'remember', definition.id, fact)
        expect(remembered.status).toBe(200)
      }),
    )
    expect((await machineCall(A, 'holis', 'recall', a.id)).body).toContain('fact A')
    expect((await machineCall(B, 'holis', 'recall', b.id)).body).toContain('fact B')
    expect((await machineCall(A, 'holis', 'recall', a.id)).body).not.toContain('fact B')
    expect(await call(A, 'holis.list')).toMatchObject([
      {
        id: a.id,
        status: 'approved',
        runs: [{ jobId: 'abc12345', report: { text: 'report fact A' } }],
      },
    ])
    expect(await call(B, 'holis.list')).toMatchObject([{ id: b.id, status: 'approved' }])
    await stopRemote(A)
    expect(await call(B, 'agent.inbox')).toMatchObject({ entries: [] })
    expect((await reportCall(B, job, reports.get(roots[B])!, b.id, 'B remains live')).status).toBe(
      200,
    )
    expect(await call(B, 'holis.list')).toMatchObject([{ id: b.id, status: 'approved' }])
    await enter(A)
    expect(await call(A, 'holis.list')).toMatchObject([{ id: a.id, status: 'approved' }])
    const restoredMemory = (await machineCall(A, 'holis', 'recall', a.id)).body
    expect(restoredMemory).toContain('fact A')
    expect(restoredMemory).not.toContain('fact B')
    expect((await machineCall(B, 'holis', 'recall', b.id)).body).toContain('fact B')
  })
})

describe("an automation's Holi run", () => {
  it.each(['busy', 'idle'])(
    'is stopped while %s when the Holi is removed, and the automation keeps it as stopped',
    async (status) => {
      const { enter, call, roots } = await rig(undefined, undefined, true, {
        retainedContexts: true,
      })
      await enter(A)
      const scout = (await call(A, 'holis.create', { name: 'Scout' })) as { id: string }
      const saved = (await call(A, 'schedules.save', {
        draft: { name: 'Digest', crons: ['0 * * * *'], prompt: 'Read.', allow: [], holi: scout.id },
      })) as { path: string; fingerprint: string }
      await call(A, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
      let rows: unknown[] = []
      const stopped: string[] = []
      adapters.run.mockImplementation(async (_bin, args) => {
        if (args.includes('--bg')) {
          rows = [{ kind: 'background', id: 'abc12345', cwd: roots[A], pid: process.pid, status }]
          return 'backgrounded · abc12345 · Digest'
        }
        if (args[0] === 'stop') {
          stopped.push(args[1]!)
          rows = []
          return ''
        }
        return JSON.stringify(rows)
      })
      await call(A, 'schedules.run', { schedule: saved.path })
      expect(await call(A, 'agent.sessions')).toMatchObject([{ id: 'abc12345' }])
      await call(A, 'holis.remove', { holi: scout.id })
      expect(stopped).toEqual(['abc12345'])
      expect(await call(A, 'holis.list')).toEqual([])
      expect(await call(A, 'schedules.list')).toMatchObject({
        schedules: [{ runs: [{ jobId: 'abc12345', stopped: true }] }],
      })
    },
  )

  it("is recorded as that Holi's, so it cannot write another Holi's memory", async () => {
    const { enter, call, capabilities, roots } = await rig(undefined, undefined, true, {
      retainedContexts: true,
    })
    await enter(A)
    const scout = (await call(A, 'holis.create', { name: 'Scout' })) as { id: string }
    const other = (await call(A, 'holis.create', { name: 'Other' })) as { id: string; dir: string }
    const saved = (await call(A, 'schedules.save', {
      draft: {
        name: 'Digest',
        crons: ['0 * * * *'],
        prompt: 'Read the digest notes.',
        allow: ['Read(digest/**)'],
        holi: scout.id,
      },
    })) as { path: string; fingerprint: string }
    await call(A, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    adapters.run.mockImplementation(async (_bin, args) =>
      args.includes('--bg') ? 'backgrounded · abc12345 · Digest' : '[]',
    )
    expect(await call(A, 'schedules.run', { schedule: saved.path })).toMatchObject({
      outcome: 'started',
      jobId: 'abc12345',
    })
    const started = adapters.run.mock.calls
      .filter(([, args]) => args.includes('--bg'))
      .map(([, args]) => args.join('\n'))
    expect(started).toHaveLength(1)
    for (const part of [
      'Digest',
      'Read the digest notes.',
      'Read(digest/**)',
      `holi holis remember ${scout.id}`,
      `\`${scout.id}\``,
    ]) {
      expect(started[0]).toContain(part)
    }
    const remember = (holi: string) =>
      capabilities.dispatch({
        door: 'cli',
        remote: A,
        name: 'holis.remember',
        params: { holi, fact: 'Mail the budget', job: 'abc12345' },
      })
    await expect(remember(other.id)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await readFile(join(roots[A], other.dir, 'MEMORY.md'), 'utf8')).toBe('')
    await remember(scout.id)
  })
})

describe('a broken settings file on this machine', () => {
  it('keeps an automation approved for Claude Code from running', async () => {
    const { enter, call, roots } = await rig(undefined, undefined, true)
    await enter(A)
    const saved = (await call(A, 'schedules.save', {
      draft: { name: 'Inbox', crons: ['0 * * * *'], prompt: 'Read notes.', allow: ['Read'] },
    })) as { path: string; fingerprint: string }
    await call(A, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    const file = join(roots[A], SETTINGS_LOCAL_FILE)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'agentProvider: codex\n- half a line: [\n')
    await expect(call(A, 'schedules.run', { schedule: saved.path })).rejects.toThrow()
    expect(adapters.run.mock.calls.filter(([, args]) => args.includes('--bg'))).toEqual([])
    await writeFile(file, 'agentProvider: claude\n')
    expect(await call(A, 'schedules.run', { schedule: saved.path })).toMatchObject({
      outcome: 'started',
    })
  })
})

async function writeVaultNote(root: string, owner: string): Promise<void> {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(`${root}/note.md`, `owned by ${owner}`)
}

describe('retained asynchronous launches', () => {
  it('revokes one schedule launch without stopping the other vault same-id run', async () => {
    const { enter, call, roots } = await rig(undefined, undefined, true, { retainedContexts: true })
    await enter(A)
    await enter(B)
    const saved = await Promise.all(
      ([A, B] as const).map(async (remote) => {
        const schedule = (await call(remote, 'schedules.save', {
          draft: { name: 'Inbox', crons: ['0 * * * *'], prompt: 'Read notes.', allow: ['Read'] },
        })) as { path: string; fingerprint: string }
        await call(remote, 'schedules.enable', {
          schedule: schedule.path,
          fingerprint: schedule.fingerprint,
        })
        return schedule
      }),
    )
    expect(saved[0]!.path).toBe(saved[1]!.path)
    const entered = deferred()
    const release = deferred()
    adapters.cleanupReleases.push(release.resolve)
    adapters.run.mockImplementation(async (_bin, args, options) => {
      if (args.includes('--bg')) {
        if (options.cwd === roots[A]) {
          entered.resolve()
          await release.promise
        }
        return 'backgrounded · abc12345 · Inbox'
      }
      return '[]'
    })
    const running = call(A, 'schedules.run', { schedule: saved[0]!.path })
    try {
      await entered.promise
      expect(await call(B, 'schedules.run', { schedule: saved[1]!.path })).toMatchObject({
        outcome: 'started',
        jobId: 'abc12345',
      })
      await call(A, 'schedules.disable', { schedule: saved[0]!.path })
    } finally {
      release.resolve()
    }
    expect(await running).toMatchObject({ outcome: 'skipped' })
    expect(await call(A, 'schedules.list')).toMatchObject({
      schedules: [{ status: 'off', runs: [] }],
    })
    expect(await call(B, 'schedules.list')).toMatchObject({
      schedules: [{ status: 'on', runs: [{ jobId: 'abc12345' }] }],
    })
    expect(
      adapters.run.mock.calls
        .filter(([, args]) => args[0] === 'stop')
        .map(([, , options]) => options.cwd),
    ).toEqual([roots[A]])
  })

  it('joins a stopped Holi launch while another same-id vault remains callable', async () => {
    const { enter, call, roots, stopRemote } = await rig(undefined, undefined, true, {
      retainedContexts: true,
    })
    await enter(A)
    await enter(B)
    await Promise.all(
      ([A, B] as const).map(async (remote) => {
        const holi = (await call(remote, 'holis.create', { name: 'Scout' })) as {
          id: string
          fingerprint: string
        }
        await call(remote, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
      }),
    )
    const entered = deferred()
    const release = deferred()
    adapters.cleanupReleases.push(release.resolve)
    adapters.run.mockImplementation(async (_bin, args, options) => {
      if (args.includes('--bg')) {
        if (options.cwd === roots[A]) {
          entered.resolve()
          await release.promise
        }
        return 'backgrounded · abc12345 · Scout'
      }
      return '[]'
    })
    await writeVaultNote(roots[A], 'A')
    await writeVaultNote(roots[B], 'B')
    const launching = call(A, 'holis.send', { holi: 'scout', path: 'note.md' }).catch(
      (error: unknown) => error,
    )
    await entered.promise
    let stopped = false
    const stopping = stopRemote(A).then(() => {
      stopped = true
    })
    try {
      expect(await call(B, 'holis.send', { holi: 'scout', path: 'note.md' })).toMatchObject({
        sessionId: 'abc12345',
      })
      expect(stopped).toBe(false)
    } finally {
      release.resolve()
    }
    expect(await launching).toBeInstanceOf(Error)
    await stopping
    expect(await call(B, 'holis.list')).toMatchObject([
      { status: 'approved', runs: [{ jobId: 'abc12345' }] },
    ])
    expect(await call(B, 'agent.inbox')).toMatchObject({ entries: [] })
    await enter(A)
    expect(await call(A, 'holis.list')).toMatchObject([{ status: 'approved', runs: [] }])
  })
})

it('waits for disposer authority on a dependent-only disable and leaves populated sibling inboxes intact', async () => {
  const { enter, call, machineCall, runCall, roots, reconcileSettings } = await rig(
    undefined,
    undefined,
    true,
    { retainedContexts: true },
  )
  await enter(A)
  await enter(B)
  const scout = (await call(A, 'holis.create', { name: 'Scout' })) as {
    id: string
    fingerprint: string
  }
  await call(A, 'holis.approve', { holi: scout.id, fingerprint: scout.fingerprint })
  adapters.run.mockImplementation(async (_bin, args) =>
    args.includes('--bg') ? 'backgrounded · feed1234 · Scout' : '[]',
  )
  await writeVaultNote(roots[A], 'A')
  const sent = (await call(A, 'holis.send', { holi: scout.id, path: 'note.md' })) as {
    sessionId: string
  }
  for (const remote of [A, B] as const) {
    const saved = (await call(remote, 'schedules.save', {
      draft: { name: 'Inbox', crons: ['0 * * * *'], prompt: 'Read notes.' },
    })) as { path: string; fingerprint: string }
    await call(remote, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    expect((await machineCall(remote, 'agent', 'notify', 'Shared notice', remote)).status).toBe(200)
  }
  const enteredWrite = deferred()
  const releaseWrite = deferred()
  const enteredLaunch = deferred()
  const releaseLaunch = deferred()
  adapters.cleanupReleases.push(releaseWrite.resolve, releaseLaunch.resolve)
  adapters.writeGates.push({
    fragment: join(roots[A], '.holi/holis/scout/.holi-tmp-'),
    entered: enteredWrite.resolve,
    wait: releaseWrite.promise,
  })
  const memory = runCall(A, sent.sessionId, 'holis', 'remember', 'scout', 'drained A fact')
  await Promise.race([
    enteredWrite.promise,
    memory.then((result) => {
      throw new Error(`Memory completed before native gate: ${result.status}`)
    }),
  ])
  adapters.run.mockImplementation(async (_bin, args, options) => {
    if (args.includes('--bg')) {
      if (options.cwd === roots[A]) {
        enteredLaunch.resolve()
        await releaseLaunch.promise
      }
      return 'backgrounded · abc12345 · Inbox'
    }
    return '[]'
  })
  const launch = call(A, 'schedules.run', { schedule: 'inbox' }).catch((error: unknown) => error)
  await enteredLaunch.promise
  expect(await call(B, 'schedules.run', { schedule: 'inbox' })).toMatchObject({
    outcome: 'started',
  })
  await writeFile(
    join(roots[A], '.holi/settings/plugins.yaml'),
    'plugins:\n  automations: false\n  holis: false\n',
  )
  let disabled = false
  const disabling = reconcileSettings(A).then(() => {
    disabled = true
  })
  try {
    await vi.waitFor(async () => {
      await expect(call(A, 'holis.list')).rejects.toThrow()
    })
    releaseLaunch.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    expect(disabled).toBe(false)
    expect(await call(B, 'schedules.list')).toMatchObject({
      schedules: [{ status: 'on', runs: [{ jobId: 'abc12345' }] }],
    })
  } finally {
    releaseLaunch.resolve()
    releaseWrite.resolve()
  }
  expect((await memory).status).toBe(200)
  await launch
  await disabling
  const inboxA = (await call(A, 'agent.inbox')) as { entries: { body: string }[] }
  const inboxB = (await call(B, 'agent.inbox')) as { entries: { body: string }[] }
  expect(JSON.stringify(inboxA)).toContain(A)
  expect(JSON.stringify(inboxA)).not.toContain(B)
  expect(JSON.stringify(inboxB)).toContain(B)
  expect(JSON.stringify(inboxB)).not.toContain(A)
  expect(await call(A, 'agent.sessions')).toEqual([])
  expect(
    adapters.run.mock.calls
      .filter(([, args]) => args[0] === 'stop')
      .map(([, , options]) => options.cwd),
  ).toEqual([roots[A]])
})

it.each(['approve', 'send'] as const)(
  'does not publish %s after its activation is revoked during native write preparation',
  async (operation) => {
    const { enter, call, roots, userData, reconcileSettings } = await rig(
      undefined,
      undefined,
      true,
      { retainedContexts: true },
    )
    await enter(A)
    const holi = (await call(A, 'holis.create', { name: 'Scout' })) as {
      id: string
      fingerprint: string
    }
    const entered = deferred()
    const release = deferred()
    adapters.cleanupReleases.push(release.resolve)
    if (operation === 'send') {
      await call(A, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
      await writeVaultNote(roots[A], 'A')
    }
    adapters.writeGates.push({
      fragment: join(userData, '.holis.json.'),
      entered: entered.resolve,
      wait: release.promise,
    })
    const approval = (
      operation === 'approve'
        ? call(A, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
        : call(A, 'holis.send', { holi: holi.id, path: 'note.md' })
    ).catch((error: unknown) => error)
    await entered.promise
    await writeFile(
      join(roots[A], '.holi/settings/plugins.yaml'),
      'plugins:\n  automations: false\n  holis: false\n',
    )
    const disabling = reconcileSettings(A)
    try {
      await vi.waitFor(async () => {
        await expect(call(A, 'holis.list')).rejects.toThrow()
      })
    } finally {
      release.resolve()
    }
    expect(await approval).toBeInstanceOf(Error)
    await disabling
    await writeFile(
      join(roots[A], '.holi/settings/plugins.yaml'),
      'plugins:\n  automations: true\n  holis: true\n',
    )
    await reconcileSettings(A)
    expect(await call(A, 'holis.list')).toMatchObject([
      { status: operation === 'approve' ? 'new' : 'approved', runs: [] },
    ])
  },
)

it('uses the original host presentation lease and immutable notification navigation', async () => {
  const { enter, call, reportCall, setActive, notifications, navigations, roots, userData } =
    await rig(undefined, undefined, true, { retainedContexts: true })
  await enter(A)
  await enter(B)
  const holi = (await call(A, 'holis.create', { name: 'Scout' })) as {
    id: string
    fingerprint: string
  }
  await call(A, 'holis.approve', { holi: holi.id, fingerprint: holi.fingerprint })
  await writeVaultNote(roots[A], 'A')
  const reports = launchScout()
  const sent = (await call(A, 'holis.send', { holi: holi.id, path: 'note.md' })) as {
    sessionId: string
  }
  setActive(A)
  const entered = deferred()
  const release = deferred()
  adapters.cleanupReleases.push(release.resolve)
  adapters.writeGates.push({
    fragment: join(userData, '.holis.json.'),
    entered: entered.resolve,
    wait: release.promise,
  })
  const before = notifications.length
  const report = reportCall(
    A,
    sent.sessionId,
    reports.get(roots[A])!,
    holi.id,
    'needs attention',
    '--needs-you',
  )
  await entered.promise
  setActive(B)
  setActive(A)
  release.resolve()
  expect((await report).status).toBe(200)
  expect(notifications).toHaveLength(before)
  expect(
    (
      await reportCall(
        A,
        sent.sessionId,
        reports.get(roots[A])!,
        holi.id,
        'fresh attention',
        '--needs-you',
      )
    ).status,
  ).toBe(200)
  expect(notifications).toHaveLength(before + 1)
  setActive(B)
  ;(notifications.at(-1) as { onClick(): void }).onClick()
  expect(navigations).toEqual([
    { plugin: 'holis', remote: A, name: 'holi-open', payload: { holi: holi.id } },
  ])
})

it('recovers one vault after a failed launch without affecting its same-id sibling', async () => {
  const { enter, call, roots, stopRemote } = await rig(undefined, undefined, true, {
    retainedContexts: true,
  })
  await enter(A)
  await enter(B)
  const schedules = await Promise.all(
    ([A, B] as const).map(async (remote) => {
      const saved = (await call(remote, 'schedules.save', {
        draft: { name: 'Inbox', crons: ['0 * * * *'], prompt: 'Read notes.' },
      })) as { path: string; fingerprint: string }
      await call(remote, 'schedules.enable', {
        schedule: saved.path,
        fingerprint: saved.fingerprint,
      })
      return saved
    }),
  )
  expect(schedules[0]!.path).toBe(schedules[1]!.path)
  adapters.run.mockImplementation(async (_bin, args, options) => {
    if (options.cwd === roots[A] && args.includes('--bg'))
      throw new Error('synthetic launch failure')
    return args.includes('--bg') ? 'backgrounded · abc12345 · Inbox' : '[]'
  })
  await expect(call(A, 'schedules.run', { schedule: schedules[0]!.path })).rejects.toThrow(
    'Claude Code could not start a session. Check that you can run claude and are signed in, then try again.',
  )
  expect(await call(B, 'schedules.run', { schedule: schedules[1]!.path })).toMatchObject({
    outcome: 'started',
    jobId: 'abc12345',
  })
  expect(await call(B, 'schedules.list')).toMatchObject({
    schedules: [{ status: 'on', runs: [{ jobId: 'abc12345' }] }],
  })

  adapters.run.mockImplementation(async (_bin, args) =>
    args.includes('--bg') ? 'backgrounded · def67890 · Inbox' : '[]',
  )
  await stopRemote(A)
  await enter(A)
  expect(await call(A, 'schedules.run', { schedule: schedules[0]!.path })).toMatchObject({
    outcome: 'started',
    jobId: 'def67890',
  })
  expect(await call(B, 'schedules.list')).toMatchObject({
    schedules: [{ status: 'on', runs: [{ jobId: 'abc12345' }] }],
  })
})

it('drains actual scheduler turn polling without finishing a sibling same-id run', async () => {
  const { enter, call, machineCall, stopRemote, roots, bridge, userData } = await rig(
    undefined,
    undefined,
    true,
    { retainedContexts: true },
  )
  await enter(A)
  await enter(B)
  const states = new Map<string, string>([
    [roots[A], 'busy'],
    [roots[B], 'busy'],
  ])
  adapters.run.mockImplementation(async (_bin, args, options) => {
    if (args.includes('--bg')) return 'backgrounded · abc12345 · Inbox'
    if (args[0] === 'agents')
      return JSON.stringify([
        {
          kind: 'background',
          id: 'abc12345',
          name: 'Inbox',
          cwd: options.cwd,
          pid: process.pid,
          status: states.get(options.cwd ?? ''),
        },
      ])
    return '[]'
  })
  for (const remote of [A, B] as const) {
    const saved = (await call(remote, 'schedules.save', {
      draft: { name: 'Inbox', crons: ['0 * * * *'], prompt: 'Read notes.' },
    })) as { path: string; fingerprint: string }
    await call(remote, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
    await call(remote, 'schedules.run', { schedule: saved.path })
    await call(remote, 'agent.sessions')
  }
  const post = (remote: typeof A | typeof B, path: string) =>
    fetch(
      `http://127.0.0.1:${bridge.port()}${path}?t=${encodeURIComponent(bridge.tokenForVault(remote))}&job=abc12345&pid=${process.pid}`,
      { method: 'POST' },
    )
  expect((await post(A, '/turn/start')).status).toBe(204)
  expect((await post(A, '/turn/end')).ok).toBe(true)
  await stopRemote(A)
  expect(await call(B, 'schedules.list')).toMatchObject({
    schedules: [{ runs: [{ jobId: 'abc12345' }] }],
  })
  expect(await call(B, 'agent.sessions')).toMatchObject([{ id: 'abc12345' }])
  expect(
    (await machineCall(B, 'agent', 'notify', 'B remains active', 'after A poll teardown')).status,
  ).toBe(200)
  const state = JSON.parse(await readFile(join(userData, 'schedules.json'), 'utf8'))
  expect(state[B]['.holi/schedules/inbox.local.md'].runs[0].finishedAt).toBeUndefined()
  expect((await post(B, '/turn/start')).status).toBe(204)
  states.set(roots[B], 'idle')
  await call(B, 'agent.sessions')
  expect((await post(B, '/turn/end')).ok).toBe(true)
  await vi.waitFor(async () => {
    const { schedules } = (await call(B, 'schedules.list')) as {
      schedules: { runs: { finishedAt?: string }[] }[]
    }
    expect(schedules[0]!.runs[0]!.finishedAt).toEqual(expect.any(String))
  })
})

it('keeps the sibling scheduler timer running through stop, restart and disable', async () => {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
  })
  vi.setSystemTime(new Date('2026-01-15T10:00:00'))
  const { enter, call, roots, stopRemote, reconcileSettings } = await rig(
    undefined,
    undefined,
    true,
    {
      retainedContexts: true,
    },
  )
  const launches = new Map<string, number>()
  adapters.run.mockImplementation(async (_bin, args, options) => {
    if (!args.includes('--bg')) return '[]'
    const root = options.cwd ?? ''
    const count = (launches.get(root) ?? 0) + 1
    launches.set(root, count)
    return `backgrounded · ${count === 1 ? 'abc12345' : 'def12345'} · Timer`
  })
  await enter(A)
  await enter(B)
  const enable = async (remote: typeof A | typeof B, name: string, cron: string) => {
    const saved = (await call(remote, 'schedules.save', {
      draft: { name, crons: [cron], prompt: 'Inspect the owned note.' },
    })) as { path: string; fingerprint: string }
    await call(remote, 'schedules.enable', { schedule: saved.path, fingerprint: saved.fingerprint })
  }
  await Promise.all(([A, B] as const).map((remote) => enable(remote, 'Same timer', '1 10 15 1 *')))
  await stopRemote(A)
  vi.setSystemTime(new Date('2026-01-15T10:02:00'))
  await vi.advanceTimersByTimeAsync(6_000)
  await vi.waitFor(async () => {
    expect(await call(B, 'schedules.list')).toMatchObject({
      schedules: [{ runs: [{ trigger: 'schedule', outcome: 'started', jobId: 'abc12345' }] }],
    })
  })
  await enter(A)
  await vi.advanceTimersByTimeAsync(6_000)
  await vi.waitFor(async () => {
    expect(await call(A, 'schedules.list')).toMatchObject({
      schedules: [{ runs: [{ trigger: 'schedule', outcome: 'started', jobId: 'abc12345' }] }],
    })
  })
  await writeFile(
    join(roots[A], '.holi/settings/plugins.yaml'),
    'plugins:\n  automations: false\n  holis: true\n',
  )
  await reconcileSettings(A)
  await expect(call(A, 'schedules.list')).rejects.toThrow()
  await enable(B, 'Next timer', '3 10 15 1 *')
  vi.setSystemTime(new Date('2026-01-15T10:04:00'))
  await vi.advanceTimersByTimeAsync(30_000)
  await vi.waitFor(async () => {
    const { schedules } = (await call(B, 'schedules.list')) as { schedules: unknown[] }
    expect(schedules).toContainEqual(
      expect.objectContaining({
        name: 'Next timer',
        runs: [expect.objectContaining({ trigger: 'schedule', outcome: 'started' })],
      }),
    )
  })
})
