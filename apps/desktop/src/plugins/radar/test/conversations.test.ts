/**
 * Conversations on this machine: the Stop hook put into and taken out of the
 * person's Claude Code settings with the rest kept, its notes read, and a
 * transcript that went quiet read by Radar's own run, which alone may answer.
 */
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import { createConversations } from '../main/conversations'
import { heardHook, hookCommand, hookState, withHook } from '../main/heard-hook'
import { EMPTY_STATE, type RadarState } from '../shared/signal'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'radar-conv-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('the Stop hook in the settings', () => {
  const spool = '/Users/me/Library/Application Support/Holi/radar-heard'
  const theirs = {
    model: 'opus',
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'python3 conventions.py' }] }],
      PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'x' }] }],
    },
  }

  it('goes in beside what is there, once, and out again leaving the rest', () => {
    const once = withHook(JSON.stringify(theirs), spool, true)
    const twice = withHook(once, spool, true)
    expect(hookState(twice, spool)).toBe('on')
    const parsed = JSON.parse(twice) as typeof theirs
    expect(parsed.model).toBe('opus')
    expect(parsed.hooks.Stop).toHaveLength(2)
    expect(parsed.hooks.PostToolUse).toEqual(theirs.hooks.PostToolUse)
    expect(JSON.parse(withHook(twice, spool, false))).toEqual(theirs)
  })

  it('tells another copy of Holi’s hook apart, and leaves a broken file alone', () => {
    expect(hookState(withHook(null, '/other', true), spool)).toBe('elsewhere')
    expect(hookState(null, spool)).toBe('off')
    expect(() => withHook('{ not json', spool, true)).toThrow(/leaves it alone/)
  })

  it('quotes a folder with a quote in it', () => {
    expect(hookCommand("/a/it's")).toContain(`d='/a/it'\\''s'`)
  })

  it('writes the file and reads back the transcripts its notes name', async () => {
    const settings = join(dir, 'claude', 'settings.json')
    const notes = join(dir, 'heard')
    const hook = heardHook(settings, notes)
    expect(await hook.set(true)).toBe('on')
    expect(await hook.state()).toBe('on')
    await writeFile(join(notes, '1-1.json'), JSON.stringify({ transcript_path: '/p/a.jsonl' }))
    await writeFile(join(notes, '1-2.json'), '{"transcript_pa')
    const now = Date.now()
    expect(await hook.heard(0, now)).toMatchObject({ files: ['/p/a.jsonl'] })
    const { latest } = await hook.heard(0, now)
    expect((await hook.heard(latest, now)).files).toEqual([])
    expect(await hook.set(false)).toBe('off')
    expect(JSON.parse(await readFile(settings, 'utf8'))).toEqual({})
  })
})

/** The state in memory. */
function memoryStore(start: RadarState = EMPTY_STATE): JsonFileStore<RadarState> & {
  value(): RadarState
} {
  let value: RadarState = start
  return {
    value: () => value,
    read: async () => value,
    async update(change) {
      value = await change(value)
      return value
    },
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20))

describe('reading a conversation', () => {
  it('reads a quiet transcript once, and takes an answer only from its own run', async () => {
    const projects = join(dir, 'projects')
    const folder = join(projects, '-w-smaller')
    await mkdir(folder, { recursive: true })
    const file = join(folder, 's1.jsonl')
    const line = (o: Record<string, unknown>) =>
      `${JSON.stringify({ sessionId: 's1', cwd: '/w/smaller', gitBranch: 'smaller-219', timestamp: '2026-12-02T09:00:00Z', ...o })}\n`
    await writeFile(
      file,
      line({ type: 'user', message: { content: 'Start it' } }) +
        line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Up on :3005.' }] } }),
    )
    // A script's run (`claude -p`) is not the person's conversation.
    const script = join(folder, 'script.jsonl')
    await writeFile(
      script,
      line({
        sessionId: 'p1',
        type: 'user',
        turnOrigin: 'sdk',
        message: { content: 'Sort these' },
      }) +
        line({
          sessionId: 'p1',
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Sorted.' }] },
        }),
    )
    const old = (Date.now() - 10 * 60_000) / 1000
    await utimes(file, old, old)
    await utimes(script, old, old)

    let clock = Date.now()
    const store = memoryStore()
    const launched: { prompt: string; allow: string[] }[] = []
    let swept = 0
    const conv = createConversations({
      store,
      projectsDir: projects,
      hook: { spool: join(dir, 'heard'), heard: async (since) => ({ files: [], latest: since }) },
      git: async () => 'git@github.com:o/memoctopus.git',
      exists: async () => true,
      watch: () => () => undefined,
      async launch(args) {
        launched.push(args)
        return { ok: true, sessionId: 'run-1' }
      },
      stop: async () => undefined,
      provider: async () => 'claude',
      model: async () => 'haiku',
      now: () => clock,
      swept: () => {
        swept++
      },
      wentOn: async () => undefined,
      log: () => undefined,
    })

    const first = await conv.collector.sweep({ previous: [], now: clock })
    expect(first).toEqual({ ok: true, signals: [] })
    await settle()
    expect(launched).toHaveLength(1)
    expect(launched[0]!.allow).toEqual(['Bash(holi radar progress:*)'])
    expect(launched[0]!.prompt).toContain('Up on :3005.')
    expect(launched[0]!.prompt).toContain('o/memoctopus, branch smaller-219')
    expect(launched[0]!.prompt).toContain('1 conversation:')
    expect(launched[0]!.prompt).not.toContain('Sorted.')

    const answer = JSON.stringify({
      conversations: [
        { key: 'c1', topic: 'Smaller features', next: { on: 'me', title: 'Test it on :3005' } },
      ],
    })
    await expect(conv.answer('someone-else', answer)).rejects.toThrow(/only Radar/)
    expect(await conv.answer('run-1', answer)).toEqual({ saved: 1, left: 0 })
    expect(swept).toBeGreaterThan(0)
    expect(store.value().progress['s1']).toMatchObject({
      repo: 'o/memoctopus',
      branch: 'smaller-219',
      next: { on: 'me', title: 'Test it on :3005' },
    })

    // Read up to where it stopped: nothing new, nothing read again.
    const again = await conv.collector.sweep({ previous: [], now: clock })
    expect(again).toMatchObject({
      ok: true,
      signals: [{ id: 'chats:s1', next: 'Test it on :3005' }],
    })
    await settle()
    expect(launched).toHaveLength(1)

    // It moved: only the new turn is read, with what was known before, once
    // a minute has passed since the last run.
    await appendFile(file, line({ type: 'user', message: { content: 'Looks good, ship it' } }))
    await utimes(file, old, old)
    clock += 2 * 60_000
    await conv.collector.sweep({ previous: [], now: clock })
    await settle()
    expect(launched).toHaveLength(2)
    expect(launched[1]!.prompt).toContain('Looks good, ship it')
    expect(launched[1]!.prompt).not.toContain('Up on :3005.')
    expect(launched[1]!.prompt).toContain('known before')
    conv.dispose()
  })

  it('closes an earlier reading the run says is the same work, into the newer one', async () => {
    const projects = join(dir, 'projects')
    const folder = join(projects, '-w-flows')
    await mkdir(folder, { recursive: true })
    const file = join(folder, 'new.jsonl')
    const clock = Date.now()
    const daysAgo = (n: number) => new Date(clock - n * 24 * 3_600_000).toISOString()
    const line = (o: Record<string, unknown>) =>
      `${JSON.stringify({ sessionId: '96e70c3f-new', cwd: '/w/flows', gitBranch: 'nav-overhaul', timestamp: daysAgo(0.1), ...o })}\n`
    await writeFile(
      file,
      line({ type: 'user', message: { content: 'Push it as a draft PR' } }) +
        line({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Opened draft PR 1631.' }] },
        }),
    )
    const old = (Date.now() - 10 * 60_000) / 1000
    await utimes(file, old, old)

    const earlier = {
      session: '461cfc0e-old',
      file: join(folder, 'old.jsonl'),
      cwd: '/w/flows-worktree',
      repo: 'o/flows',
      branch: 'projects-workflows',
      topic: 'Navigation overhaul PR (#1604)',
      next: { on: 'me' as const, title: 'Reopen PR #1604 next week' },
      waiting: [],
      done: [],
      decisions: [],
      at: daysAgo(7),
      read: daysAgo(0.2),
    }
    const store = memoryStore({ ...EMPTY_STATE, progress: { [earlier.session]: earlier } })
    const launched: { prompt: string }[] = []
    const wentOn: { older: string; newer: string }[] = []
    const conv = createConversations({
      store,
      projectsDir: projects,
      hook: { spool: join(dir, 'heard'), heard: async (since) => ({ files: [], latest: since }) },
      git: async () => 'git@github.com:o/flows.git',
      exists: async () => true,
      watch: () => () => undefined,
      async launch(args) {
        launched.push(args)
        return { ok: true, sessionId: 'run-1' }
      },
      stop: async () => undefined,
      provider: async () => 'claude',
      model: async () => '',
      now: () => clock,
      swept: () => undefined,
      async wentOn(links) {
        wentOn.push(...links.map((l) => ({ older: l.older.session, newer: l.newer.session })))
      },
      log: () => undefined,
    })

    await conv.collector.sweep({ previous: [], now: clock })
    await settle()
    expect(launched[0]!.prompt).toContain(
      `- 461cfc0e: ${daysAgo(7).slice(0, 10)}, branch projects-workflows`,
    )

    await conv.answer(
      'run-1',
      JSON.stringify({
        conversations: [
          {
            key: 'c1',
            topic: 'Navigation overhaul, draft PR 1631',
            next: { on: 'me', title: 'Decide the open questions' },
            same: ['461cfc0e', 'not-shown'],
          },
        ],
      }),
    )
    expect(wentOn).toEqual([{ older: '461cfc0e-old', newer: '96e70c3f-new' }])
    const progress = store.value().progress
    expect(progress['461cfc0e-old']!.into).toBe('96e70c3f-new')
    expect(progress['96e70c3f-new']!.into).toBeUndefined()
    // The older reading says nothing any more; the newer one carries the work.
    const after = await conv.collector.sweep({ previous: [], now: clock })
    expect(after).toMatchObject({ ok: true, signals: [{ id: 'chats:96e70c3f-new' }] })
    conv.dispose()
  })
})
