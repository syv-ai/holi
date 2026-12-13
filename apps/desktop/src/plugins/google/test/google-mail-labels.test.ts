import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMailLabels } from '../main/mail-labels'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function labels() {
  const root = await mkdtemp(join(tmpdir(), 'holi-mail-labels-'))
  roots.push(root)
  return { root, coordinator: createMailLabels(root) }
}

async function automatic(coordinator: ReturnType<typeof createMailLabels>) {
  const preferences = await coordinator.preferences('connection')
  await coordinator.setPreferences(
    'connection',
    { ...preferences, automatic: true, boardSync: true },
    preferences.revision,
  )
}

describe('personal mail labels', () => {
  it('replaces automatic labels while retaining manual positive and negative choices', async () => {
    const { coordinator } = await labels()
    await automatic(coordinator)
    let state = await coordinator.suggest('connection', 'thread', ['fyi'], 0)
    state = await coordinator.suggest('connection', 'thread', ['reply-needed'], state.revision)
    expect(state.labels).toEqual(['reply-needed'])
    state = await coordinator.change('connection', 'thread', 'notification', true, state.revision)
    state = await coordinator.change(
      'connection',
      'thread',
      'decision-needed',
      false,
      state.revision,
    )
    state = await coordinator.suggest(
      'connection',
      'thread',
      ['decision-needed', 'action-needed'],
      state.revision,
    )
    expect(state.labels).toEqual(['action-needed', 'notification'])
    state = await coordinator.suggest('connection', 'thread', [], state.revision)
    expect(state.labels).toEqual(['notification'])
  })

  it('keeps an explicit FYI choice instead of an actionable suggestion', async () => {
    const { coordinator } = await labels()
    await automatic(coordinator)
    const state = await coordinator.change('connection', 'thread', 'fyi', true, 0)
    expect(
      (await coordinator.suggest('connection', 'thread', ['action-needed'], state.revision)).labels,
    ).toEqual(['fyi'])
  })

  it('completion durably suppresses all actionable suggestions and preserves information', async () => {
    const { root, coordinator } = await labels()
    await automatic(coordinator)
    let state = await coordinator.suggest(
      'connection',
      'thread',
      ['reply-needed', 'notification', 'subscriptions'],
      0,
    )
    state = await coordinator.complete('connection', 'thread', state.revision)
    expect(state.labels).toEqual(['subscriptions', 'notification'])
    const reopened = createMailLabels(root)
    state = await reopened.suggest(
      'connection',
      'thread',
      ['reply-needed', 'action-needed', 'decision-needed', 'notification', 'subscriptions'],
      state.revision,
    )
    expect(state.labels).toEqual(['subscriptions', 'notification'])
    expect((await reopened.read('connection', 'thread')).labels).toEqual([
      'subscriptions',
      'notification',
    ])
  })

  it('allows disabling every label and removing existing choices but refuses new additions', async () => {
    const { coordinator } = await labels()
    let state = await coordinator.change('connection', 'thread', 'reply-needed', true, 0)
    await coordinator.setPreferences(
      'connection',
      { enabled: [], automatic: true, boardSync: true },
      0,
    )
    expect((await coordinator.read('connection', 'thread')).labels).toEqual(['reply-needed'])
    await expect(
      coordinator.change('connection', 'thread', 'notification', true, state.revision),
    ).rejects.toThrow()
    state = await coordinator.change('connection', 'thread', 'reply-needed', false, state.revision)
    state = await coordinator.suggest('connection', 'thread', ['action-needed'], state.revision)
    expect(state.labels).toEqual([])
  })

  it('serializes competing writes even from separate coordinators', async () => {
    const { root, coordinator } = await labels()
    const outcomes = await Promise.allSettled([
      coordinator.change('connection', 'thread', 'notification', true, 0),
      createMailLabels(root).change('connection', 'thread', 'subscriptions', true, 0),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1)
    const state = await coordinator.read('connection', 'thread')
    expect(state.revision).toBe(1)
    expect(state.labels).toHaveLength(1)
  })

  it('rejects a queued mutation when its binding expires before it starts', async () => {
    const { coordinator } = await labels()
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = coordinator.change(
      'connection',
      'thread',
      'notification',
      true,
      0,
      {},
      async () => {
        entered()
        await gate
      },
    )
    await started
    let current = true
    const next = coordinator.change('connection', 'thread', 'subscriptions', true, 1, {}, () => {
      if (!current) throw new Error('Account changed')
    })
    const rejected = expect(next).rejects.toThrow('Account changed')
    current = false
    release()
    await first
    await rejected
    expect((await coordinator.read('connection', 'thread')).labels).toEqual(['notification'])
  })

  it('rechecks asynchronous guards before committing the temporary file', async () => {
    const { root, coordinator } = await labels()
    await coordinator.change('connection', 'thread', 'notification', true, 0)
    const before = await readFile(join(root, 'google-mail-labels.json'), 'utf8')
    await expect(
      coordinator.change('connection', 'thread', 'subscriptions', true, 1, {}, async () => {
        if ((await readdir(root)).some((name) => name.endsWith('.tmp')))
          throw new Error('Account changed')
      }),
    ).rejects.toThrow('Account changed')
    expect(await readFile(join(root, 'google-mail-labels.json'), 'utf8')).toBe(before)
    expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('does not reject a committed mutation when a subscriber throws', async () => {
    const { root, coordinator } = await labels()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    coordinator.subscribe(() => {
      throw new Error('UI stopped')
    })
    await expect(
      coordinator.change('connection', 'thread', 'notification', true, 0),
    ).resolves.toMatchObject({ labels: ['notification'] })
    expect((await createMailLabels(root).read('connection', 'thread')).labels).toEqual([
      'notification',
    ])
  })

  it('treats object prototype names as independent connection and thread keys', async () => {
    const { root, coordinator } = await labels()
    await coordinator.change('__proto__', 'constructor', 'notification', true, 0)
    await coordinator.change('constructor', '__proto__', 'subscriptions', true, 0)
    const reopened = createMailLabels(root)
    expect((await reopened.read('__proto__', 'constructor')).labels).toEqual(['notification'])
    expect((await reopened.read('constructor', '__proto__')).labels).toEqual(['subscriptions'])
    expect((await reopened.read('prototype', 'constructor')).labels).toEqual([])
  })

  it('migrates saved general opt-in and resumes board sync without losing annotations', async () => {
    const { root, coordinator } = await labels()
    await writeFile(
      join(root, 'google-mail-labels.json'),
      JSON.stringify({
        version: 1,
        accounts: {
          connection: {
            preferences: {
              enabled: ['reply-needed'],
              automatic: true,
              approvedProvider: 'pi',
              revision: 7,
            },
            threads: { thread: { labels: ['reply-needed'], revision: 1 } },
          },
        },
      }),
    )
    const preferences = await coordinator.preferences('connection')
    expect(preferences).toMatchObject({ automatic: true, boardSync: true, revision: 7 })
    await coordinator.setPreferences('connection', { ...preferences, boardSync: false }, 7)
    await expect(createMailLabels(root).complete('connection', 'thread', 1)).rejects.toThrow()
    expect((await coordinator.read('connection', 'thread')).labels).toEqual(['reply-needed'])
    await coordinator.setPreferences('connection', { ...preferences, boardSync: true }, 8)
    expect((await coordinator.complete('connection', 'thread', 1)).labels).toEqual([])
  })

  it('serializes a disabling save ahead of queued completion without clearing labels', async () => {
    const { coordinator } = await labels()
    await coordinator.change('connection', 'thread', 'reply-needed', true, 0)
    const preferences = await coordinator.preferences('connection')
    const disabling = coordinator.setPreferences(
      'connection',
      { ...preferences, boardSync: false },
      0,
    )
    const completion = coordinator.complete('connection', 'thread', 1)
    const refused = expect(completion).rejects.toThrow()
    await disabling
    await refused
    expect((await coordinator.read('connection', 'thread')).labels).toEqual(['reply-needed'])
    expect((await coordinator.preferences('another-account')).boardSync).toBe(true)
  })

  it.each([
    '{broken',
    JSON.stringify({
      version: 1,
      accounts: {
        connection: {
          threads: {},
          preferences: { enabled: [], automatic: false, boardSync: true, revision: -1 },
        },
      },
    }),
  ])('refuses corrupt durable state without overwriting it', async (text) => {
    const { root, coordinator } = await labels()
    const path = join(root, 'google-mail-labels.json')
    await writeFile(path, text)
    await expect(
      coordinator.change('connection', 'thread', 'notification', true, 0),
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(text)
  })
})
