import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createMailLabelClassifier,
  type MailLabelClassifierDeps,
} from '../main/mail-label-classifier'
import { createMailLabelClassifierState } from '../main/mail-label-classifier-state'
import { createMailLabels } from '../main/mail-labels'
import { MailLabelAgentCleanupError } from '../main/mail-label-agent'
import { GoogleApiError } from '../main/api'

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'mail-classifier-'))
  directories.push(dir)
  const labels = createMailLabels(dir)
  await labels.setPreferences(
    'connection',
    { enabled: ['reply-needed', 'fyi'], automatic: true, boardSync: true },
    0,
  )
  let at = 1_000_000
  let history = 10
  let current = true
  const messages = new Map<
    string,
    { id: string; threadId: string; internalDate: string; labelIds: string[]; snippet: string }
  >()
  const events: {
    at: number
    messagesAdded?: { message: { id: string; threadId: string } }[]
    labelsAdded?: unknown[]
  }[] = []
  const reads: string[] = []
  const calls: string[] = []
  let answer = (prompt: string) => {
    const emails = JSON.parse(prompt.split('```json\n')[1]!.split('\n```')[0]!) as {
      threadId: string
    }[]
    return JSON.stringify({
      results: emails.map(({ threadId }) => ({ threadId, labels: ['reply-needed'] })),
    })
  }
  const api = {
    async get<T>(path: string, params?: Record<string, string | string[] | undefined>): Promise<T> {
      reads.push(path)
      if (path.endsWith('/profile')) return { historyId: String(history) } as T
      if (path.endsWith('/history'))
        return {
          historyId: String(history),
          history: events.filter((event) => event.at > Number(params?.startHistoryId)),
        } as T
      const message = messages.get(path.split('/').at(-1)!)
      if (!message) throw new Error('Missing fixture message')
      return structuredClone(message) as T
    },
  }
  const signal = new AbortController()
  const deps: MailLabelClassifierDeps = {
    connectionIds: () => ['connection'],
    bind: async () => ({ revision: 'binding', isCurrent: () => current, api }),
    provider: async () => 'claude',
    labels,
    state: createMailLabelClassifierState(dir),
    run: async ({ prompt }) => {
      calls.push(prompt)
      return answer(prompt)
    },
    signal: signal.signal,
    vault: 'owner/repo',
    now: () => at,
  }
  return {
    dir,
    deps,
    labels,
    calls,
    reads,
    signal,
    classifier: () =>
      createMailLabelClassifier({ ...deps, state: createMailLabelClassifierState(dir) }),
    advance: (amount = 300_000) => {
      at += amount
    },
    disconnect: () => {
      current = false
    },
    answer: (fn: typeof answer) => {
      answer = fn
    },
    add(
      id: string,
      options: { labels?: string[]; date?: number; thread?: string; snippet?: string } = {},
    ) {
      const message = {
        id,
        threadId: options.thread ?? id,
        internalDate: String(options.date ?? at),
        labelIds: options.labels ?? ['INBOX'],
        snippet: options.snippet ?? 'Please reply to this request.',
      }
      messages.set(id, message)
      events.push({
        at: ++history,
        messagesAdded: [{ message: { id, threadId: message.threadId } }],
      })
    },
    readEvent() {
      events.push({
        at: ++history,
        labelsAdded: [{ message: { id: 'a', threadId: 'a' }, labelIds: ['UNREAD'] }],
      })
    },
  }
}

describe('future-only personal mail classification', () => {
  it('silently baselines without scanning old mail, rejects historical imports, and classifies a new message once across restart', async () => {
    const f = await fixture()
    f.add('a', { date: 1 })
    const first = f.classifier()
    await first.poll()
    expect(f.reads.every((path) => path.endsWith('/profile'))).toBe(true)
    expect(f.calls).toHaveLength(0)
    f.add('b', { date: 1 })
    f.add('c')
    await first.poll()
    expect((await f.labels.read('connection', 'c')).labels).toEqual(['reply-needed'])
    expect((await f.labels.read('connection', 'b')).labels).toEqual([])
    await first.stop()
    f.advance()
    const restarted = f.classifier()
    await restarted.poll()
    expect(f.calls).toHaveLength(1)
    await restarted.stop()
  })

  it('does not spend on read/unread changes, outgoing messages, or disabled classification', async () => {
    const f = await fixture()
    const classifier = f.classifier()
    await classifier.poll()
    f.readEvent()
    f.add('a', { labels: ['SENT'] })
    f.add('b', { labels: ['DRAFT'] })
    f.add('c', { labels: ['SPAM'] })
    f.add('d', { labels: ['TRASH'] })
    await classifier.poll()
    expect(f.calls).toHaveLength(0)
    await f.labels.setPreferences(
      'connection',
      { automatic: false, boardSync: true, enabled: ['reply-needed'] },
      1,
    )
    f.add('e')
    await classifier.poll()
    expect(f.calls).toHaveLength(0)
    await classifier.stop()
  })

  it('does not ask for the agent while automatic labels are off', async () => {
    const f = await fixture()
    await f.labels.setPreferences(
      'connection',
      { automatic: false, boardSync: true, enabled: ['reply-needed'] },
      1,
    )
    f.deps.provider = async () => {
      throw new Error('no default agent')
    }
    const classifier = f.classifier()
    await expect(classifier.poll()).resolves.toBeUndefined()
    await classifier.stop()
  })

  it('accepts empty labels and does not retry the message', async () => {
    const f = await fixture()
    f.answer(() => JSON.stringify({ results: [{ threadId: 'a', labels: [] }] }))
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a', { labels: ['INBOX'] })
    await classifier.poll()
    f.advance()
    await classifier.poll()
    expect((await f.labels.read('connection', 'a')).labels).toEqual([])
    expect(f.calls).toHaveLength(1)
    await classifier.stop()
  })

  it('coalesces threads, caps batches at eight and rate limits across restart', async () => {
    const f = await fixture()
    const classifier = f.classifier()
    await classifier.poll()
    for (let i = 1; i <= 10; i++) f.add(i.toString(16))
    f.add('ff', { thread: '1' })
    await classifier.poll()
    expect(
      JSON.parse(f.calls[0]!.split('```json\n')[1]!.split('\n```')[0]!) as unknown[],
    ).toHaveLength(8)
    await classifier.stop()
    const restarted = f.classifier()
    await restarted.poll()
    expect(f.calls).toHaveLength(1)
    f.advance()
    await restarted.poll()
    expect(f.calls).toHaveLength(2)
    expect((await f.labels.read('connection', '1')).revision).toBe(1)
    expect((await f.labels.read('connection', 'a')).labels).toEqual(['reply-needed'])
    await restarted.stop()
  })

  it('preserves queued and unseen arrivals across a board-sync save and restart', async () => {
    const f = await fixture()
    const classifier = f.classifier()
    await classifier.poll()
    for (let i = 1; i <= 9; i++) f.add(i.toString(16))
    await classifier.poll()
    expect((await f.labels.read('connection', '9')).labels).toEqual([])
    f.add('a')
    const preferences = await f.labels.preferences('connection')
    await f.labels.setPreferences(
      'connection',
      { ...preferences, boardSync: false },
      preferences.revision,
    )
    await expect(
      f.labels.setPreferences('connection', preferences, preferences.revision),
    ).rejects.toThrow()
    await classifier.stop()
    const restarted = f.classifier()
    await restarted.poll()
    expect(f.calls).toHaveLength(1)
    f.advance()
    await restarted.poll()
    expect((await f.labels.read('connection', '9')).labels).toEqual(['reply-needed'])
    expect((await f.labels.read('connection', 'a')).labels).toEqual(['reply-needed'])
    expect(f.calls).toHaveLength(2)
    await restarted.stop()
  })

  it.each([false, true])(
    'accepts an awaited classification after switching board sync to %s',
    async (boardSync) => {
      const f = await fixture()
      let preferences = await f.labels.preferences('connection')
      await f.labels.setPreferences(
        'connection',
        { ...preferences, boardSync: !boardSync },
        preferences.revision,
      )
      let entered!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      f.deps.run = async () => {
        entered()
        await gate
        return '{"results":[{"threadId":"a","labels":["reply-needed"]}]}'
      }
      const classifier = f.classifier()
      await classifier.poll()
      f.add('a')
      const poll = classifier.poll()
      await started
      preferences = await f.labels.preferences('connection')
      await f.labels.setPreferences(
        'connection',
        { ...preferences, boardSync },
        preferences.revision,
      )
      release()
      await poll
      expect((await f.labels.read('connection', 'a')).labels).toEqual(['reply-needed'])
      await classifier.stop()
    },
  )

  it.each(['automatic', 'enabled'] as const)(
    'fences a running result after %s changes even when restored before completion',
    async (setting) => {
      const f = await fixture()
      f.deps.run = async () => {
        const preferences = await f.labels.preferences('connection')
        const changed = await f.labels.setPreferences(
          'connection',
          setting === 'automatic'
            ? { ...preferences, automatic: false }
            : { ...preferences, enabled: ['reply-needed'] },
          preferences.revision,
        )
        await f.labels.setPreferences('connection', preferences, changed.revision)
        return '{"results":[{"threadId":"a","labels":["reply-needed"]}]}'
      }
      const classifier = f.classifier()
      await classifier.poll()
      f.add('a')
      await classifier.poll()
      expect((await f.labels.read('connection', 'a')).labels).toEqual([])
      await classifier.stop()
    },
  )

  it.each([6, 7])(
    'migrates legacy preferences without reviving stale classifier currency (%s)',
    async (preferenceRevision) => {
      const f = await fixture()
      f.add('a')
      await writeFile(
        join(f.dir, 'google-mail-labels.json'),
        JSON.stringify({
          version: 1,
          accounts: {
            connection: {
              preferences: {
                enabled: ['reply-needed', 'fyi'],
                automatic: true,
                approvedProvider: 'pi',
                revision: 7,
              },
              threads: {},
            },
          },
        }),
      )
      await writeFile(
        join(f.dir, 'google-mail-label-classifier.json'),
        JSON.stringify({
          version: 1,
          connections: {
            connection: {
              historyId: '11',
              preferenceRevision,
              enabledAt: 1_000_000,
              candidates: [{ messageId: 'a', threadId: 'a', historyId: '11' }],
              attempted: [],
              lastRunAt: 0,
            },
          },
        }),
      )
      const labels = createMailLabels(f.dir)
      const preferences = await labels.preferences('connection')
      await labels.setPreferences(
        'connection',
        { ...preferences, boardSync: false },
        preferences.revision,
      )
      const classifier = f.classifier()
      await classifier.poll()
      expect((await labels.read('connection', 'a')).labels).toEqual(
        preferenceRevision === 7 ? ['reply-needed'] : [],
      )
      f.advance()
      f.add('b')
      await classifier.poll()
      expect((await labels.read('connection', 'b')).labels).toEqual(['reply-needed'])
      await classifier.stop()
    },
  )

  it('shares the vault budget fairly between continuously busy accounts across restarts', async () => {
    const f = await fixture()
    await f.labels.setPreferences(
      'second',
      { enabled: ['reply-needed'], automatic: true, boardSync: true },
      0,
    )
    f.deps.connectionIds = () => ['connection', 'second']
    const first = f.classifier()
    await first.poll()
    for (let i = 1; i <= 10; i++) f.add(i.toString(16))
    await first.poll()
    expect((await f.labels.read('connection', '1')).labels).toEqual(['reply-needed'])
    expect((await f.labels.read('second', '1')).labels).toEqual([])
    expect(f.calls).toHaveLength(1)
    await first.stop()
    f.advance()
    for (let i = 11; i <= 20; i++) f.add(i.toString(16))
    const restarted = f.classifier()
    await restarted.poll()
    expect((await f.labels.read('second', '1')).labels).toEqual(['reply-needed'])
    expect(f.calls).toHaveLength(2)
    f.advance()
    await restarted.poll()
    expect((await f.labels.read('connection', '9')).labels).toEqual(['reply-needed'])
    expect(f.calls).toHaveLength(3)
    await restarted.stop()
  })

  it('reports an account API failure after allowing a healthy account to classify', async () => {
    const f = await fixture()
    await f.labels.setPreferences(
      'second',
      { enabled: ['reply-needed'], automatic: true, boardSync: true },
      0,
    )
    f.deps.connectionIds = () => ['connection', 'second']
    const bind = f.deps.bind
    let failed = false
    const failure = new GoogleApiError('unknown', 503, 'Unavailable')
    f.deps.bind = async (id) => {
      const binding = (await bind(id))!
      return id === 'connection' && failed
        ? {
            ...binding,
            api: {
              get: async () => {
                throw failure
              },
            },
          }
        : binding
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    failed = true
    await expect(classifier.poll()).rejects.toBe(failure)
    expect((await f.labels.read('second', 'a')).labels).toEqual(['reply-needed'])
    expect(f.calls).toHaveLength(1)
    await classifier.stop()
  })

  it.each([false, true])(
    'uses the newest same-thread arrival first, including tied dates (%s)',
    async (tie) => {
      const f = await fixture()
      const classifier = f.classifier()
      await classifier.poll()
      f.add('a', {
        thread: 'f',
        date: tie ? 1_000_000 : 1_000_001,
        snippet: tie ? 'Old update' : 'Please approve the latest request',
      })
      f.add('b', {
        thread: 'f',
        date: 1_000_000,
        snippet: tie ? 'Please approve the latest request' : 'Old update',
      })
      await classifier.poll()
      const emails = JSON.parse(f.calls[0]!.split('```json\n')[1]!.split('\n```')[0]!) as {
        threadId: string
        snippet: string
      }[]
      expect(emails).toHaveLength(1)
      expect(emails[0]!.snippet.startsWith('Please approve the latest request')).toBe(true)
      expect(emails[0]!.snippet).toContain('Old update')
      f.advance()
      await classifier.poll()
      expect(f.calls).toHaveLength(1)
      await classifier.stop()
    },
  )

  it('keeps arrivals outside the bounded context available for a later run', async () => {
    const f = await fixture()
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a', { thread: 'f', snippet: 'Earlier request' })
    f.add('b', { thread: 'f', snippet: 'Newest request '.padEnd(500, 'x') })
    await classifier.poll()
    expect(f.calls[0]).toContain('Newest request')
    expect(f.calls[0]).not.toContain('Earlier request')
    f.advance()
    await classifier.poll()
    expect(f.calls[1]).toContain('Earlier request')
    await classifier.stop()
  })

  it('lets manual changes and completion win over late responses', async () => {
    const f = await fixture()
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    f.add('b')
    f.deps.run = async () => {
      await f.labels.change('connection', 'a', 'fyi', true, 0)
      await f.labels.complete('connection', 'b', 0)
      return JSON.stringify({
        results: [
          { threadId: 'a', labels: ['reply-needed'] },
          { threadId: 'b', labels: ['reply-needed'] },
        ],
      })
    }
    await classifier.stop()
    const late = f.classifier()
    await late.poll()
    expect((await f.labels.read('connection', 'a')).labels).toEqual(['fyi'])
    expect((await f.labels.read('connection', 'b')).labels).toEqual([])
    await late.stop()
  })

  it.each([
    'not json',
    '{"results":[]}',
    '{"results":[{"threadId":"a","labels":["unknown"]}]}',
    '{"results":[{"threadId":"b","labels":["reply-needed"]}]}',
    '{"results":[{"threadId":"a","labels":["reply-needed","reply-needed"]}]}',
    '{"results":[{"threadId":"a","labels":["reply-needed","fyi"]}]}',
    'x'.repeat(16_385),
  ])('discards invalid output without writes or automatic retries (%#)', async (output) => {
    const f = await fixture()
    f.answer(() => output)
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    await expect(classifier.poll()).rejects.toThrow()
    expect((await f.labels.read('connection', 'a')).revision).toBe(0)
    f.advance()
    await classifier.poll()
    expect(f.calls).toHaveLength(1)
    await classifier.stop()
  })

  it('fences account invalidation and activation cancellation before applying results', async () => {
    const f = await fixture()
    f.deps.run = async () => {
      f.disconnect()
      f.signal.abort()
      return '{"results":[{"threadId":"a","labels":["reply-needed"]}]}'
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    await classifier.poll()
    expect((await f.labels.read('connection', 'a')).revision).toBe(0)
    await classifier.stop()
  })

  it('silently rebaselines expired history and overflowing queues instead of scanning backlog', async () => {
    const f = await fixture()
    const bind = f.deps.bind
    let expired = true
    f.deps.bind = async (id) => {
      const binding = (await bind(id))!
      return {
        ...binding,
        api: {
          get: async <T>(
            path: string,
            params?: Record<string, string | string[] | undefined>,
          ): Promise<T> => {
            if (expired && path.endsWith('/history'))
              throw new GoogleApiError('not-found', 404, 'Expired history')
            return binding.api.get<T>(path, params)
          },
        },
      }
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    await classifier.poll()
    expect(f.calls).toHaveLength(0)
    expired = false
    for (let i = 20; i < 121; i++) f.add(i.toString(16))
    await classifier.poll()
    expect(f.calls).toHaveLength(0)
    f.add('ffff')
    await classifier.poll()
    expect((await f.labels.read('connection', 'ffff')).labels).toEqual(['reply-needed'])
    expect((await f.labels.read('connection', 'a')).labels).toEqual([])
    await classifier.stop()
  })

  it('routes subsequent arrivals to a changed provider without reapproval and fences its old result', async () => {
    const f = await fixture()
    const preferences = await f.labels.preferences('connection')
    await f.labels.setPreferences(
      'connection',
      { ...preferences, boardSync: false },
      preferences.revision,
    )
    let provider = 'claude'
    const providers: string[] = []
    f.deps.provider = async () => provider
    f.deps.run = async (input) => {
      providers.push(input.provider)
      const threadId = provider === 'claude' ? 'a' : 'b'
      provider = 'pi'
      return JSON.stringify({ results: [{ threadId, labels: ['reply-needed'] }] })
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    await classifier.poll()
    expect((await f.labels.read('connection', 'a')).labels).toEqual([])
    expect((await f.labels.preferences('connection')).automatic).toBe(true)
    f.advance()
    f.add('b')
    await classifier.poll()
    expect(providers).toEqual(['claude', 'pi'])
    expect((await f.labels.read('connection', 'b')).labels).toEqual(['reply-needed'])
    await classifier.stop()
  })

  it('does not classify arrivals when every label is disabled', async () => {
    const f = await fixture()
    await f.labels.setPreferences(
      'connection',
      { enabled: [], automatic: true, boardSync: true },
      1,
    )
    const classifier = f.classifier()
    f.add('a')
    await classifier.poll()
    expect(f.calls).toHaveLength(0)
    expect(f.reads).toHaveLength(0)
    await classifier.stop()
  })

  it('cancels and joins an in-flight run on stop without applying its late answer', async () => {
    const f = await fixture()
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let cleaned = false
    f.deps.run = async ({ signal }) => {
      entered()
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      await Promise.resolve()
      cleaned = true
      return '{"results":[{"threadId":"a","labels":["reply-needed"]}]}'
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    const poll = classifier.poll()
    await started
    await classifier.stop()
    await poll
    expect(cleaned).toBe(true)
    expect((await f.labels.read('connection', 'a')).labels).toEqual([])
  })

  it('pauses every account when cleanup cannot be confirmed', async () => {
    const f = await fixture()
    await f.labels.setPreferences(
      'second',
      { enabled: ['reply-needed'], automatic: true, boardSync: true },
      0,
    )
    f.deps.connectionIds = () => ['connection', 'second']
    let starts = 0
    f.deps.run = async () => {
      starts++
      throw new MailLabelAgentCleanupError('Unconfirmed')
    }
    const classifier = f.classifier()
    await classifier.poll()
    f.add('a')
    await expect(classifier.poll()).rejects.toThrow(MailLabelAgentCleanupError)
    f.advance()
    f.add('b')
    await classifier.poll()
    expect(starts).toBe(1)
    expect((await f.labels.read('second', 'a')).labels).toEqual([])
    await classifier.stop()
  })
})
