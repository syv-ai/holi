import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { emptyVaultSnapshot, parseStatusesFile, type VaultSnapshot } from '@holi/shared'
import { dashCollector } from '../main/collectors/dash'
import { messageText } from '../main/collectors/discord'
import { githubCollector } from '../main/collectors/github'
import { calendarCollector, mailCollector, ownText, threadText } from '../main/collectors/google'
import { githubRepo, sessionsCollector } from '../main/collectors/sessions'
import {
  meetingsCollector,
  micLines,
  notesCollector,
  tasksCollector,
} from '../main/collectors/vault'
import { parseReport } from '../shared/report'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const input = { previous: [], now: NOW }

const pr = (over: Record<string, unknown>) => ({
  id: 'PR1',
  number: 7,
  title: 'Fix login',
  url: 'https://github.com/o/r/pull/7',
  updatedAt: '2026-11-30T10:00:00Z',
  isDraft: false,
  headRefName: 'fix-login',
  author: { login: 'anna' },
  repository: { nameWithOwner: 'o/r' },
  reviewDecision: 'REVIEW_REQUIRED',
  mergeable: 'MERGEABLE',
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  ...over,
})

function fakeFetch(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch
}

describe('githubCollector', () => {
  it('is off without a token', async () => {
    const c = githubCollector({ token: () => null, fetch: fakeFetch({}) })
    expect(await c.sweep(input)).toEqual({ ok: false, off: 'Not signed in to GitHub' })
  })

  it('says where each of my pull requests stands, and asks for reviews', async () => {
    let login: string | null = null
    const c = githubCollector({
      token: () => 't',
      viewer: (l) => {
        login = l
      },
      fetch: fakeFetch({
        data: {
          viewer: { login: 'me' },
          mine: {
            nodes: [
              pr({
                id: 'A',
                commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
              }),
              pr({ id: 'B' }),
              pr({ id: 'C', reviewDecision: 'APPROVED' }),
              {},
            ],
          },
          review: { nodes: [pr({ id: 'R' })] },
          assigned: {
            nodes: [
              {
                id: 'I',
                number: 3,
                title: 'Bug',
                url: 'u',
                updatedAt: 'x',
                repository: { nameWithOwner: 'o/r' },
              },
            ],
          },
        },
      }),
    })
    const res = await c.sweep(input)
    expect(login).toBe('me')
    if (!res.ok) throw new Error('failed')
    const by = Object.fromEntries(res.signals.map((s) => [s.id, s]))
    expect(by['github:A']).toMatchObject({
      stuck: true,
      detail: 'CI is failing',
      branch: 'fix-login',
      repo: 'o/r',
    })
    expect(by['github:B']).toMatchObject({ waiting: true, detail: 'Waiting for review' })
    expect(by['github:C']).toMatchObject({ stuck: true, detail: 'Approved: ready to merge' })
    expect(by['github:review:R']).toMatchObject({ kind: 'review', blocking: true, who: 'anna' })
    expect(by['github:I']).toMatchObject({ kind: 'issue' })
    expect(res.signals).toHaveLength(5)
  })

  it('fails with what GitHub said', async () => {
    const c = githubCollector({
      token: () => 't',
      fetch: fakeFetch({ errors: [{ message: 'Bad credentials' }] }),
    })
    expect(await c.sweep(input)).toEqual({ ok: false, error: 'Bad credentials' })
  })
})

describe('dashCollector', () => {
  it('is off with no dashctl', async () => {
    expect(await dashCollector(async () => null).sweep(input)).toMatchObject({
      ok: false,
      off: expect.any(String),
    })
  })

  it('reads tasks and names their projects', async () => {
    const run = async (args: readonly string[]) =>
      args[0] === 'projects'
        ? JSON.stringify([{ id: 'p', name: 'holi', path: '/work/holi' }])
        : JSON.stringify([
            {
              id: '1',
              projectId: 'p',
              name: 'Fix',
              branch: 'fix',
              path: '/x',
              state: 'waiting',
              detail: 'permission',
              archived: false,
              createdAt: 'c',
            },
            {
              id: '2',
              projectId: 'p',
              name: 'Old',
              branch: 'old',
              path: '/y',
              state: 'idle',
              archived: true,
              createdAt: 'c',
            },
            {
              id: '3',
              projectId: 'q',
              name: 'Run',
              branch: '',
              path: '/z',
              state: 'working',
              archived: false,
              createdAt: 'c',
            },
          ])
    const res = await dashCollector(run, async (path) =>
      path === '/work/holi' ? 'syv-ai/holi' : null,
    ).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(
      res.signals.map((s) => [
        s.id,
        s.title,
        s.stuck ?? false,
        s.waiting ?? false,
        s.branch,
        s.repo,
      ]),
    ).toEqual([
      ['dash:1', 'Fix (holi)', true, false, 'fix', 'syv-ai/holi'],
      ['dash:3', 'Run', false, true, undefined, undefined],
    ])
  })

  it('says what dashctl refused', async () => {
    const res = await dashCollector(async () => {
      throw new Error('access denied')
    }).sweep(input)
    expect(res).toEqual({ ok: false, error: 'dashctl: access denied' })
  })
})

describe('sessionsCollector', () => {
  it('reads a GitHub remote', () => {
    expect(githubRepo('git@github.com:syv-ai/holi.git')).toBe('syv-ai/holi')
    expect(githubRepo('https://github.com/syv-ai/holi')).toBe('syv-ai/holi')
    expect(githubRepo('https://gitlab.com/x/y')).toBeNull()
  })

  it('lists recent branches with commits ahead', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radar-sessions-'))
    await mkdir(join(dir, 'proj'))
    const line = (cwd: string, branch: string) =>
      `${JSON.stringify({ type: 'user', cwd, gitBranch: branch })}\n`
    await writeFile(join(dir, 'proj', 'a.jsonl'), line('/repo', 'feat'))
    await writeFile(join(dir, 'proj', 'b.jsonl'), line('/repo', 'main'))
    await writeFile(join(dir, 'proj', 'c.jsonl'), line('/repo', 'merged'))
    const git = async (_cwd: string, args: string[]) => {
      if (args[0] === 'rev-parse' && args[1] === '--verify')
        return args[3] === 'refs/heads/feat' ? 'sha1' : 'sha2'
      if (args[0] === 'remote') return 'git@github.com:o/r.git'
      if (args[0] === 'rev-parse') return 'origin/main'
      if (args[0] === 'rev-list') return args[2]!.endsWith('sha1') ? '2' : '0'
      return ''
    }
    const res = await sessionsCollector({ projectsDir: dir, git, exists: async () => true }).sweep({
      previous: [],
      now: Date.now(),
    })
    if (!res.ok) throw new Error('failed')
    expect(res.signals.map((s) => [s.id, s.detail, s.version])).toEqual([
      ['sessions:o/r:feat', '2 commits with no pull request', 'sha1'],
    ])
  })
})

describe('google collectors', () => {
  it('reads unanswered invites and the next meeting', async () => {
    const event = (over: Record<string, unknown>) => ({
      id: 'e',
      title: 'Standup',
      start: '2026-12-01T11:00:00Z',
      allDay: false,
      htmlLink: 'h',
      busy: true,
      kind: 'default',
      mine: true,
      myResponse: 'accepted',
      organizer: 'Bo',
      attendeeCount: 4,
      ...over,
    })
    const res = await calendarCollector(async () => [
      event({ id: 'a', title: 'Past', start: '2026-12-01T09:00:00Z' }),
      event({ id: 'b' }),
      event({
        id: 'c',
        title: 'Offsite',
        myResponse: 'needsAction',
        start: '2026-12-03T09:00:00Z',
      }),
    ]).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(res.nextMeeting).toEqual({ title: 'Standup', start: '2026-12-01T11:00:00Z', url: 'h' })
    expect(res.signals.map((s) => [s.id, s.who, s.blocking])).toEqual([['calendar:c', 'Bo', true]])
  })

  it('is off while Google is not connected', async () => {
    const res = await calendarCollector(async () => {
      throw Object.assign(new Error('not connected'), { code: 'UNAVAILABLE' })
    }).sweep(input)
    expect(res).toEqual({ ok: false, off: 'Google is not connected' })
  })

  it('reads unanswered threads once per version', async () => {
    const calls: string[] = []
    const call = async (name: string) => {
      calls.push(name)
      if (name === 'google.search') {
        return {
          threads: [
            {
              id: 't1',
              subject: 'Offer',
              from: { name: 'Anna', email: 'a@x' },
              date: '2026-12-01T08:00:00Z',
              snippet: 's',
              answered: false,
              messageCount: 2,
              webUrl: 'w',
              important: false,
            },
            {
              id: 't2',
              subject: 'Re',
              from: { name: '', email: 'me@x' },
              date: 'd',
              snippet: 's',
              answered: true,
              messageCount: 1,
              webUrl: 'w',
              important: false,
            },
            {
              id: 't3',
              subject: 'The numbers',
              from: { name: '', email: 'me@x' },
              date: '2026-11-27T08:00:00Z',
              snippet: 's',
              answered: true,
              messageCount: 1,
              webUrl: 'w',
              important: false,
            },
          ],
        }
      }
      return {
        messages: [
          {
            from: { name: 'Anna', email: 'a@x' },
            to: [{ name: 'Bo', email: 'bo@x' }],
            date: 'd',
            body: 'Can you send it?',
          },
        ],
      }
    }
    const c = mailCollector(call, async () => 'in:inbox')
    const first = await c.sweep(input)
    if (!first.ok) throw new Error('failed')
    // t2 I answered with no date to tell its age; t3 I sent days ago and
    // nobody answered: a follow-up, on the person it went to.
    expect(first.signals.map((s) => [s.id, s.who, s.kind])).toEqual([
      ['mail:t1', 'Anna', 'message'],
      ['mail:sent:t3', 'Bo', 'follow-up'],
    ])
    expect(first.signals[0]!.text).toContain('Can you send it?')
    calls.length = 0
    await c.sweep({ previous: first.signals, now: NOW })
    expect(calls).toEqual(['google.search'])
    // Read an older way, a thread is read again, its version as it was.
    calls.length = 0
    const older = first.signals.map(({ read: _read, ...s }) => s)
    const again = await c.sweep({ previous: older, now: NOW })
    expect(calls).toEqual(['google.search', 'google.thread'])
    if (!again.ok) throw new Error('failed')
    expect(again.signals[0]).toMatchObject({ version: first.signals[0]!.version, read: 2 })
  })

  it.each([
    [
      'Outlook',
      'Which one?\n\n________________________________\nFra: Nikolaj\nSendt: i dag\nOld ask?',
    ],
    ['Gmail', 'Which one?\n\nOn Thu, 3 Dec 2026 at 10:17, Nikolaj <n@x>\nwrote:\n> Old ask?'],
    ['Danish', 'Which one?\n\nDen tors. 3. dec. 2026 kl. 10.17 skrev Nikolaj <n@x>:\nOld ask?'],
    ['quoted lines', 'Which one?\n> Old ask?'],
    ['an original message', 'Which one?\n-----Original Message-----\nOld ask?'],
  ])('keeps a message in its own words, not the history it quotes (%s)', (_, body) => {
    expect(ownText(body)).toBe('Which one?')
  })

  it('reads a thread from the person’s last message on, so what they answered is not asked again', () => {
    const chris = { name: 'Chris', email: 'c@x' }
    const me = { name: 'Nikolaj', email: 'n@x' }
    const text = threadText({
      messages: [
        { from: me, date: 'd0', body: 'Here is the plan.', sent: true },
        { from: chris, date: 'd1', body: 'Which API permission does it need?' },
        {
          from: me,
          date: 'd2',
          body: 'None in Entra; Exchange instead.\n\nOn Thu, Chris wrote:\n> Which API permission?',
          sent: true,
        },
        { from: chris, date: 'd3', body: 'Which of these is ours?\n> None in Entra' },
      ],
    })
    expect(text).toBe(
      [
        'From me (sent; what it answers is answered), d2:\nNone in Entra; Exchange instead.',
        'From Chris, d3:\nWhich of these is ours?',
      ].join('\n\n---\n\n'),
    )
  })

  it('keeps the newest message whole when a thread runs over, dropping the oldest', () => {
    const a = { name: 'Anna', email: 'a@x' }
    const text = threadText(
      {
        messages: [
          { from: a, date: 'd1', body: 'x'.repeat(50) },
          { from: a, date: 'd2', body: 'The new question?' },
        ],
      },
      40,
    )
    expect(text).toBe('From Anna, d2:\nThe new question?')
  })
})

describe('vault collectors', () => {
  async function vault(files: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), 'radar-vault-'))
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(join(root, rel, '..'), { recursive: true })
      await writeFile(join(root, rel), text)
    }
    return root
  }

  it('lists open note checkboxes, not those in meetings', async () => {
    const root = await vault({
      'Day.md': '- [ ] call Anna\n- [x] done',
      'M.meeting/minutes.md': '- [ ] not here',
    })
    const snapshot: VaultSnapshot = {
      ...emptyVaultSnapshot(),
      docs: [
        { path: 'Day.md', kind: 'note', updatedAt: '2026-11-30T10:00:00Z' },
        { path: 'M.meeting/minutes.md', kind: 'note', updatedAt: '2026-11-30T10:00:00Z' },
      ],
    }
    const res = await notesCollector({
      root,
      snapshot: () => snapshot,
      statuses: async () => [],
      viewer: () => null,
    }).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(res.signals.map((s) => [s.title, s.path])).toEqual([['call Anna', 'Day.md']])
  })

  it('makes a finished meeting one message: its minutes and what I said', async () => {
    const root = await vault({
      'M/2026-11-30 Sync.meeting/minutes.md':
        '# Sync\n\n## Action points\n\n- [ ] Send the offer (Pricing)\n\n## Discussion\n\n### Beta (0:01–2:00)\n\n- The voice should sound more local.\n\nKeywords: voice, beta',
      'M/2026-11-30 Sync.meeting/transcript.local.md':
        '# Sync\n\n**Mic audio** · 0:01\n\nI will send it Friday.\n\n**Speaker 2** · 0:05\n\nGood.',
      'M/2026-11-30 Live.meeting/minutes.md':
        '# Live\n\n> Draft: the meeting is still being recorded.\n\n## Action points\n\n- [ ] x',
    })
    const snapshot: VaultSnapshot = {
      ...emptyVaultSnapshot(),
      docs: [
        {
          path: 'M/2026-11-30 Sync.meeting/minutes.md',
          kind: 'note',
          updatedAt: '2026-11-30T10:00:00Z',
        },
        {
          path: 'M/2026-11-30 Live.meeting/minutes.md',
          kind: 'note',
          updatedAt: '2026-11-30T10:00:00Z',
        },
      ],
    }
    const res = await meetingsCollector({
      root,
      snapshot: () => snapshot,
      statuses: async () => [],
      viewer: () => null,
    }).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(res.signals).toHaveLength(1)
    expect(res.signals[0]).toMatchObject({
      id: 'meetings:M/2026-11-30 Sync.meeting',
      title: 'Sync',
      kind: 'message',
    })
    expect(res.signals[0]!.text).toContain('Send the offer')
    // Feedback lives in the discussion more often than in the action points.
    expect(res.signals[0]!.text).toContain('The voice should sound more local.')
    expect(res.signals[0]!.text).not.toContain('Keywords:')
    expect(res.signals[0]!.text).toContain('I will send it Friday.')
    expect(res.signals[0]!.text).not.toContain('Good.')
  })

  it('reads only the mic', () => {
    expect(
      micLines(
        '**Speaker 1** · 0:00\n\nno\n\n**Mic audio** · 0:02\n\nyes\n\n## Topic · 1:00\n\nno',
      ),
    ).toBe('yes')
  })

  it('lists my open tasks', async () => {
    const task = (path: string, over: Record<string, unknown> = {}) => ({
      path,
      title: path,
      status: 'todo',
      tags: [],
      assignees: [],
      description: '',
      ...over,
    })
    const snapshot = {
      ...emptyVaultSnapshot(),
      claimed: {
        tasks: {
          items: [
            task('task.mine.local.md', { priority: 'urgent', estimate: '30m' }),
            task('task.shared.md'),
            task('task.anna.md', { assignees: ['anna'] }),
            task('task.me.md', { assignees: ['Me'] }),
            task('task.done.local.md', { status: 'done' }),
          ],
          errors: [],
        },
      },
    } as unknown as VaultSnapshot
    const res = await tasksCollector({
      root: '/',
      snapshot: () => snapshot,
      statuses: async () => parseStatusesFile(null).statuses,
      viewer: () => 'me',
    }).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(res.signals.map((s) => [s.path, s.urgency, s.minutes])).toEqual([
      ['task.mine.local.md', 'urgent', 30],
      ['task.me.md', undefined, undefined],
    ])
  })

  it('reads who waits on a task, so it ranks as them waiting', async () => {
    const snapshot = {
      ...emptyVaultSnapshot(),
      claimed: {
        tasks: {
          items: [
            {
              path: 'svar.local.md',
              title: 'Svar Simon',
              status: 'todo',
              tags: ['radar'],
              assignees: [],
              description: '',
              extra: { who: ' Simon ' },
            },
            {
              path: 'plain.local.md',
              title: 'Plain',
              status: 'todo',
              tags: [],
              assignees: [],
              description: '',
            },
          ],
          errors: [],
        },
      },
    } as unknown as VaultSnapshot
    const res = await tasksCollector({
      root: '/',
      snapshot: () => snapshot,
      statuses: async () => parseStatusesFile(null).statuses,
      viewer: () => 'me',
    }).sweep(input)
    if (!res.ok) throw new Error('failed')
    expect(res.signals.map((s) => [s.title, s.who, s.blocking])).toEqual([
      ['Svar Simon', 'Simon', true],
      ['Plain', undefined, undefined],
    ])
  })
})

describe('discord and connected tools', () => {
  it('reads a forward', () => {
    expect(
      messageText({
        id: '1',
        channel_id: 'c',
        author: { id: 'u', username: 'me' },
        content: '',
        timestamp: 't',
        message_snapshots: [{ message: { content: 'Can you look at the invoice?' } }],
      }),
    ).toBe('Forwarded:\nCan you look at the invoice?')
  })

  it('reads a report, keeping what passes', () => {
    const signals = parseReport(
      JSON.stringify({
        items: [
          {
            key: 'flow-1',
            title: 'Invoice flow failing',
            state: 'stuck',
            url: 'https://x',
            due: 'soon',
          },
          { key: 'flow-1', title: 'duplicate' },
          { title: 'no key' },
          { key: 'flow-2', title: 'Review', state: 'needs-me', url: 'javascript:x', who: 'Bo' },
        ],
      }),
      NOW,
    )
    expect(signals.map((s) => [s.id, s.stuck ?? false, s.blocking ?? false, s.url, s.due])).toEqual(
      [
        ['mcp:flow-1', true, false, 'https://x', undefined],
        ['mcp:flow-2', false, true, undefined, undefined],
      ],
    )
  })
})
