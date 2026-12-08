/**
 * The curator and working on an item: its answer checked field by field,
 * its suggestions waiting for a yes and never made again after a no, an
 * approved project written into the file with the file's comments kept, a
 * close that can be undone, the run answering only for itself, a Dash task
 * in the right project on the right branch, and a merge in a session noticed.
 */
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import { attentionReader } from '../main/attention'
import { createCurator } from '../main/curator'
import { dashLauncher, DashRefusal } from '../main/dash-launch'
import { doneLogWriter } from '../main/done-log'
import { briefOf } from '../shared/brief'
import { CURATE_SYSTEM, parseCuration } from '../shared/curate'
import { machineName, type DoneLine } from '../shared/done-log'
import { ANSWER_FORM } from '../shared/answer-form'
import { KEEP_SYSTEM } from '../shared/case-keep'
import {
  answerProposal,
  applyCuration,
  applyOverride,
  applyPlacement,
  declinedCaseLines,
} from '../shared/merge'
import { REPORT_SYSTEM } from '../shared/report'
import { TASK_NOTE_SYSTEM } from '../shared/task-note'
import { TRIAGE_SYSTEM } from '../shared/triage'
import { addProject, EMPTY_CONFIG, parseRadarConfig } from '../shared/projects'
import { rank, type Item } from '../shared/rank'
import { EMPTY_STATE, type RadarState } from '../shared/signal'

const NOW = Date.parse('2026-12-01T10:00:00Z')

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'mail',
  kind: 'follow-up',
  title: `Item ${id}`,
  reason: 'Waiting 5 days on Adam',
  tier: 5,
  pinned: false,
  version: 'v1',
  at: '2026-11-20T08:00:00Z',
  ...over,
})

describe('the answer', () => {
  it('keeps what names an item it was given, and drops the rest', () => {
    const answer = parseCuration(
      JSON.stringify({
        assign: { a: 'Memoctopus', ghost: 'X' },
        projects: [
          {
            name: 'Memoctopus',
            repos: ['OS2sandbox/memoctopus-mvp', 'not a repo'],
            mail: ['os2.dk', 'x y'],
          },
        ],
        close: [
          { item: 'a', reason: 'You sent the contract on 28 Nov.' },
          { item: 'ghost', reason: 'x' },
          { item: 'b' },
        ],
      }),
      new Set(['a', 'b']),
    )
    expect(answer.assign).toEqual({ a: 'Memoctopus' })
    expect(answer.projects).toEqual([
      {
        name: 'Memoctopus',
        repos: ['os2sandbox/memoctopus-mvp'],
        mail: ['os2.dk'],
        keywords: [],
        reason: '',
      },
    ])
    expect(answer.close).toEqual([{ item: 'a', reason: 'You sent the contract on 28 Nov.' }])
    expect(() => parseCuration('nope', new Set())).toThrow('not JSON')
  })
})

it('suggests a case for work two or more of its items serve, with what done means', () => {
  const answer = parseCuration(
    JSON.stringify({
      cases: [
        {
          title: 'Rollekatalog',
          project: 'Memoctopus',
          items: ['a', 'b', 'ghost'],
          steps: ['Chris confirms login via Intra', '  '],
          summary: 'Roles from the rollekatalog.',
          reason: 'The meeting and two mails are about it.',
        },
        { title: 'One item only', items: ['a'] },
      ],
    }),
    new Set(['a', 'b']),
  )
  expect(answer.cases).toEqual([
    {
      title: 'Rollekatalog',
      project: 'Memoctopus',
      items: ['a', 'b'],
      steps: ['Chris confirms login via Intra'],
      summary: 'Roles from the rollekatalog.',
      reason: 'The meeting and two mails are about it.',
    },
  ])
  const s = applyCuration(EMPTY_STATE, answer, [item('a'), item('b')], EMPTY_CONFIG, NOW)
  expect(s.curation.proposals).toEqual([
    expect.objectContaining({
      kind: 'case',
      key: 'case:Radar/cases/rollekatalog.md',
      items: [
        { id: 'a', title: 'Item a' },
        { id: 'b', title: 'Item b' },
      ],
    }),
  ])
})

describe('a case said no to', () => {
  const ask = (id: string) => item(id, { signalId: id.replace(/[#~]\d+$/, '') })
  const suggest = (title: string, items: string[], close: string[] = []) => ({
    assign: {},
    projects: [],
    cases: [{ title, items, steps: ['Done'], summary: 's', reason: 'r' }],
    close: close.map((id) => ({ item: id, reason: 'Done in the meeting on 2 Dec.' })),
  })
  const given = ['mail:t#0', 'mail:t~0', 'mail:t~1', 'mail:u#0', 'chats:c~0'].map(ask)

  it('is not suggested again under another title, its mails read again included', () => {
    const s = applyCuration(
      EMPTY_STATE,
      suggest('DSB security skills til udviklerne', ['mail:t#0', 'mail:t~0']),
      given,
      EMPTY_CONFIG,
      NOW,
    )
    const no = answerProposal(s, 'case:Radar/cases/dsb-security-skills-til-udviklerne.md', true)
    expect(no.curation.declinedCases).toEqual([
      { title: 'DSB security skills til udviklerne', items: ['mail:t#0', 'mail:t~0'] },
    ])
    // The same thread, its asks numbered anew, under a new title: still no.
    const again = applyCuration(
      no,
      suggest('DSB skills til testing', ['mail:t~1', 'mail:t#0', 'mail:u#0']),
      given,
      EMPTY_CONFIG,
      NOW,
    )
    expect(again.curation.proposals).toEqual([])
    // Work mostly of its own is a case of its own.
    const other = applyCuration(
      no,
      suggest('Kontrakt', ['mail:u#0', 'chats:c~0', 'mail:t#0']),
      given,
      EMPTY_CONFIG,
      NOW,
    )
    expect(other.curation.proposals.map((p) => p.key)).toEqual(['case:Radar/cases/kontrakt.md'])
  })

  it('is listed for the curator, by title and with what it was made of', () => {
    const curation = {
      ...EMPTY_STATE.curation,
      declined: ['case:Radar/cases/haralds-dilemma.md', 'close:x@v1', 'case:Radar/cases/dsb.md'],
      declinedCases: [{ title: 'DSB', items: ['mail:t#0', 'gone'] }],
    }
    expect(
      declinedCaseLines(curation, (id) => (id === 'mail:t#0' ? 'Give Peter access' : undefined)),
    ).toEqual(['haralds dilemma', 'DSB (Give Peter access)'])
  })

  it('is gone with the waiting ones for the same work under other titles', () => {
    const s = applyCuration(
      EMPTY_STATE,
      {
        assign: {},
        projects: [],
        close: [],
        cases: [
          {
            title: 'Pharmadanmark: agent',
            items: ['mail:t#0', 'mail:t~0'],
            steps: ['s'],
            summary: 's',
            reason: 'r',
          },
          {
            title: 'Kontrakt',
            items: ['mail:u#0', 'chats:c~0'],
            steps: ['s'],
            summary: 's',
            reason: 'r',
          },
        ],
      },
      given,
      EMPTY_CONFIG,
      NOW,
    )
    // Waiting alongside, from a run before the waiting one was answered.
    const twice = {
      ...s,
      curation: {
        ...s.curation,
        proposals: [
          ...s.curation.proposals,
          { ...s.curation.proposals[0]!, key: 'case:Radar/cases/pharmadanmark-agenten.md' },
        ],
      },
    }
    const no = answerProposal(twice, 'case:Radar/cases/pharmadanmark-agent.md', true)
    expect(no.curation.proposals.map((p) => p.key)).toEqual(['case:Radar/cases/kontrakt.md'])
  })

  it('leaves out of a case what the same answer closes', () => {
    const s = applyCuration(
      EMPTY_STATE,
      suggest('DSB', ['mail:t#0', 'mail:t~0', 'mail:t~1'], ['mail:t#0', 'mail:t~0']),
      given,
      EMPTY_CONFIG,
      NOW,
    )
    // One item left is no case.
    expect(s.curation.proposals.filter((p) => p.kind === 'case')).toEqual([])
  })
})

describe('one piece of work', () => {
  const given = ['mail:t#0', 'mail:t~0', 'mail:t#1', 'mail:u#0', 'chats:c~0'].map((id) =>
    item(id, { signalId: id.replace(/[#~]\d+$/, '') }),
  )
  const answer = (cases: { title: string; items: string[] }[]) => ({
    assign: {},
    projects: [],
    cases: cases.map((c) => ({ ...c, steps: ['s'], summary: 's', reason: 'r' })),
    close: [],
  })

  it('is one suggested case, however many titles an answer or a later run gives it', () => {
    const s = applyCuration(
      EMPTY_STATE,
      answer([
        {
          title: 'Pharmadanmark: agent til ansættelseskontrakter',
          items: ['mail:t#0', 'mail:t~0'],
        },
        { title: 'Pharmadanmark-agent til gennemgang', items: ['mail:t~0', 'mail:t#0'] },
        { title: 'Kontrakt', items: ['mail:u#0', 'chats:c~0'] },
      ]),
      given,
      EMPTY_CONFIG,
      NOW,
    )
    expect(s.curation.proposals.map((p) => p.key)).toEqual([
      'case:Radar/cases/pharmadanmark-agent-til-ansaettelseskontrakter.md',
      'case:Radar/cases/kontrakt.md',
    ])
    // A later run names it again, its asks read anew: the newer replaces it.
    const later = applyCuration(
      s,
      answer([{ title: 'Pharmadanmark-agent til gennemgang', items: ['mail:t#1', 'mail:t~0'] }]),
      given,
      EMPTY_CONFIG,
      NOW + 60_000,
    )
    expect(later.curation.proposals.map((p) => p.key)).toEqual([
      'case:Radar/cases/kontrakt.md',
      'case:Radar/cases/pharmadanmark-agent-til-gennemgang.md',
    ])
  })
})

describe('suggestions', () => {
  const items = [item('a'), item('b')]
  const answer = {
    assign: { a: 'Memoctopus' },
    projects: [{ name: 'Memoctopus', repos: [], mail: ['os2.dk'], keywords: [], reason: 'r' }],
    cases: [],
    close: [{ item: 'b', reason: 'Settled in the meeting on 27 Nov.' }],
  }

  it('wait for a yes, and are not made again after a no', () => {
    const s = applyCuration(EMPTY_STATE, answer, items, EMPTY_CONFIG, NOW)
    expect(s.curation.assign).toEqual({ a: 'Memoctopus' })
    expect(s.curation.proposals.map((p) => p.key)).toEqual(['project:memoctopus', 'close:b@v1'])
    const declined = answerProposal(s, 'close:b@v1', true)
    expect(declined.curation.proposals.map((p) => p.key)).toEqual(['project:memoctopus'])
    const again = applyCuration(declined, answer, items, EMPTY_CONFIG, NOW)
    expect(again.curation.proposals.map((p) => p.key)).toEqual(['project:memoctopus'])
  })

  it('never suggests a project the file already names', () => {
    const config = parseRadarConfig('projects:\n  - name: memoctopus\n')
    const s = applyCuration(EMPTY_STATE, answer, items, config, NOW)
    expect(s.curation.proposals.map((p) => p.kind)).toEqual(['close'])
  })

  it('closes with the reason kept, and Restore undoes it', () => {
    const closed = applyOverride(
      EMPTY_STATE,
      'b',
      { kind: 'done', version: 'v1', title: 'Item b', source: 'mail', reason: 'Settled' },
      NOW,
    )
    expect(closed.closed).toEqual([
      {
        id: 'b',
        title: 'Item b',
        source: 'mail',
        at: new Date(NOW).toISOString(),
        byPerson: true,
        reason: 'Settled',
      },
    ])
    expect(applyOverride(closed, 'b', { kind: 'restore' }, NOW).closed).toEqual([])
  })
})

describe('the projects file', () => {
  it('gains an approved project, and keeps what the person wrote', () => {
    const text =
      '# mine\nprojects:\n  - name: Holi # the app\n    repos: [syv-ai/holi]\npeople: []\n'
    const next = addProject(text, {
      name: 'Memoctopus',
      repos: ['os2sandbox/memoctopus-mvp'],
      mail: [],
      keywords: ['memo'],
    })
    expect(next).toContain('# mine')
    expect(next).toContain('# the app')
    expect(parseRadarConfig(next).projects.map((p) => [p.name, p.repos, p.keywords])).toEqual([
      ['Holi', ['syv-ai/holi'], []],
      ['Memoctopus', ['os2sandbox/memoctopus-mvp'], ['memo']],
    ])
    expect(
      parseRadarConfig(addProject(null, { name: 'A', repos: [], mail: ['a.dk'], keywords: [] }))
        .projects,
    ).toHaveLength(1)
  })
})

describe('the curator run', () => {
  function setup(start: RadarState = EMPTY_STATE, items: Item[] = [item('a')]) {
    let value: RadarState = start
    const store: JsonFileStore<RadarState> = {
      read: async () => value,
      update: async (change) => (value = await change(value)),
    }
    const launches: { allow: string[]; deny: string[]; prompt: string }[] = []
    const overtaken: { item: Item; reason: string; into?: string }[] = []
    let now = NOW
    const curator = createCurator({
      store,
      input: async () => ({ items, config: EMPTY_CONFIG, known: [], cases: [] }),
      launch: async (args) => {
        launches.push(args)
        return { ok: true, sessionId: 'run1' }
      },
      stop: async () => undefined,
      provider: async () => 'claude',
      model: async () => 'sonnet',
      now: () => now,
      changed: () => undefined,
      overtaken: async (closes) => void overtaken.push(...closes),
      log: () => undefined,
    })
    return {
      curator,
      launches,
      overtaken,
      state: () => value,
      tick: (ms: number) => (now += ms),
    }
  }

  it('waits for the sources by itself, runs at once when asked, and reads but never writes', async () => {
    const { curator, launches } = setup()
    curator.kick()
    await vi.waitFor(() => expect(curator.status().state).toBe('idle'))
    expect(launches).toHaveLength(0)
    curator.kick(true)
    await vi.waitFor(() => expect(launches).toHaveLength(1))
    expect(launches[0]!.allow).toContain('Bash(holi google search:*)')
    expect(launches[0]!.deny).toEqual(expect.arrayContaining(['Edit', 'Write', 'WebFetch']))
    curator.dispose()
  })

  it('is told the cases the person said no to', async () => {
    const { curator, launches } = setup({
      ...EMPTY_STATE,
      curation: {
        ...EMPTY_STATE.curation,
        declined: ['case:Radar/cases/haralds-dilemma.md'],
      },
    })
    curator.kick(true)
    await vi.waitFor(() => expect(launches).toHaveLength(1))
    expect(launches[0]!.prompt).toContain('Cases the person said no to')
    expect(launches[0]!.prompt).toContain('- haralds dilemma')
    curator.dispose()
  })

  it('reads what the person said as they closed items', async () => {
    const { curator, launches } = setup({
      ...EMPTY_STATE,
      closeNotes: [
        {
          id: 'mail:9',
          title: 'Reply to the newsletter',
          source: 'mail',
          kind: 'message',
          why: 'not-a-task',
          note: 'Newsletters are never work',
          at: '2026-11-30T09:00:00Z',
        },
      ],
    })
    curator.kick(true)
    await vi.waitFor(() => expect(launches).toHaveLength(1))
    expect(launches[0]!.prompt).toContain(
      '2026-11-30 closed "Reply to the newsletter" (mail/message): Not a task: Newsletters are never work',
    )
    curator.dispose()
  })

  it('reads each item against what came after it, and closes what Radar read itself at once', async () => {
    const step = item('chats:s1', {
      source: 'chats',
      kind: 'conversation',
      title: 'Contract for the Harald game',
      reason: 'Next: say whether to add the logging clause',
      at: '2026-11-30T14:00:00Z',
    })
    const issue = item('github:i1', { source: 'github', kind: 'issue', title: 'Clause wording' })
    const sent = item('chats:s2', { source: 'chats', kind: 'conversation', title: 'Harald demo' })
    const { curator, launches, overtaken, state } = setup(
      {
        ...EMPTY_STATE,
        closed: [
          {
            id: 'mail:x',
            title: 'Send Adam the demo link',
            source: 'mail',
            at: '2026-12-01T09:00:00Z',
          },
        ],
        progress: {
          s2: {
            session: 's2',
            file: '/t/s2.jsonl',
            cwd: '/r',
            topic: 'Harald demo',
            next: { on: 'none' },
            waiting: [],
            done: ['Sent the signed contract to Adam'],
            decisions: [],
            at: '2026-12-01T10:00:00Z',
            read: '2026-12-01T10:02:00Z',
          },
        },
      },
      [step, issue, sent],
    )
    curator.kick(true)
    await vi.waitFor(() => expect(launches).toHaveLength(1))
    expect(launches[0]!.prompt).toContain(
      '2026-12-01 Harald demo: Sent the signed contract to Adam',
    )
    expect(launches[0]!.prompt).toContain('2026-12-01 mail: Send Adam the demo link')
    await curator.answer(
      'run1',
      JSON.stringify({
        close: [
          { item: 'chats:s1', reason: 'You sent Adam the contract on 1 Dec', into: 'chats:s2' },
          { item: 'github:i1', reason: 'The contract went out on 1 Dec' },
        ],
      }),
    )
    expect(overtaken).toEqual([
      { item: step, reason: 'You sent Adam the contract on 1 Dec', into: 'chats:s2' },
    ])
    expect(state().curation.proposals.map((p) => p.key)).toEqual(['close:github:i1@v1'])
    curator.dispose()
  })

  it('says so when a run stops without answering', async () => {
    const { curator } = setup()
    curator.kick(true)
    await vi.waitFor(() => expect(curator.status().state).toBe('running'))
    curator.turnEnded('run1')
    await vi.waitFor(() => expect(curator.status().state).toBe('failed'))
    curator.dispose()
  })

  it('takes an answer only from its own run', async () => {
    const { curator, state } = setup()
    curator.kick(true)
    await vi.waitFor(() => expect(curator.status().state).toBe('running'))
    await expect(curator.answer('other', '{}')).rejects.toThrow('only Radar')
    await curator.answer('run1', JSON.stringify({ assign: { a: 'Holi' } }))
    expect(state().curation.assign).toEqual({ a: 'Holi' })
    curator.dispose()
  })
})

describe('Dash', () => {
  function setup(projects: unknown, archived = false) {
    const calls: string[][] = []
    const launcher = dashLauncher({
      reposOf: async (project) => (project === 'Memoctopus' ? ['OS2sandbox/memoctopus-mvp'] : []),
      run: async (args) => {
        calls.push([...args])
        if (args[0] === 'projects') return JSON.stringify(projects)
        if (args[1] === 'get') return JSON.stringify({ id: args[2], archived })
        if (args[1] === 'archive' || args[1] === 'restore') return 'ok'
        if (args[1] === 'create') return JSON.stringify({ task: { id: 't9' }, session: 'started' })
        return '{}'
      },
      git: async (cwd) =>
        cwd === '/work/memo' ? 'git@github.com:OS2sandbox/memoctopus-mvp.git' : '',
    })
    return { launcher, calls }
  }

  it('lists the tasks that are open, each with its project, and tells one a message', async () => {
    const calls: string[][] = []
    const launcher = dashLauncher({
      reposOf: async () => [],
      run: async (args) => {
        calls.push([...args])
        if (args[0] === 'projects') return JSON.stringify([{ id: 'p1', name: 'flows' }])
        if (args[1] === 'list') {
          return JSON.stringify([
            { id: 't1', projectId: 'p1', name: 'Portal', state: 'idle', archived: false },
            { id: 't2', projectId: 'p1', name: 'Old', state: 'idle', archived: true },
            { id: 't3', projectId: 'p9', name: 'Loose', state: 'working', archived: false },
          ])
        }
        return '{}'
      },
      git: async () => '',
    })
    expect(await launcher.tasks()).toEqual([
      { id: 't1', name: 'Portal', project: 'flows', state: 'idle' },
      { id: 't3', name: 'Loose', state: 'working' },
    ])
    await launcher.tell('t1', 'Also the appendix.')
    expect(calls.at(-1)).toEqual([
      'tasks',
      'message',
      't1',
      '--text',
      'Also the appendix.',
      '--from',
      'Radar',
      '--no-reply',
    ])
  })

  it('makes a new branch from one checked out in another worktree', async () => {
    const calls: string[][] = []
    const launcher = dashLauncher({
      reposOf: async () => [],
      run: async (args) => {
        calls.push([...args])
        if (args[0] === 'projects') return JSON.stringify([{ id: 'p1', path: '/work/flows' }])
        if (args[1] === 'create') return JSON.stringify({ task: { id: 't9' } })
        return '{}'
      },
      git: async (_cwd, args) =>
        args[0] === 'worktree'
          ? 'worktree /work/flows\nbranch refs/heads/main\n\nworktree /w/x\nbranch refs/heads/date-picker\n'
          : 'git@github.com:syv-ai/flows.git',
    })
    await launcher.start(
      item('b', {
        kind: 'branch',
        source: 'sessions',
        repo: 'syv-ai/flows',
        branch: 'date-picker',
      }),
    )
    const create = calls.find((c) => c[1] === 'create')!
    expect(create).toEqual(expect.arrayContaining(['--base-ref', 'date-picker']))
    expect(create).not.toContain('existing-branch')
    expect(create[create.indexOf('--prompt') + 1]).toContain('checked out in another worktree')
  })

  it("fetches a pull request's branch this machine does not have, a fork's included, before Dash starts on it", async () => {
    const calls: string[][] = []
    const git: string[][] = []
    const launcher = dashLauncher({
      reposOf: async () => [],
      run: async (args) => {
        calls.push([...args])
        if (args[0] === 'projects') return JSON.stringify([{ id: 'p2', path: '/work/memo' }])
        if (args[1] === 'create') return JSON.stringify({ task: { id: 't9' } })
        return '{}'
      },
      git: async (_cwd, args) => {
        git.push([...args])
        if (args[0] === 'rev-parse') throw new Error('no such ref')
        return args[0] === 'remote' ? 'git@github.com:OS2sandbox/memoctopus-mvp.git' : ''
      },
    })
    await launcher.start(
      item('r', {
        kind: 'review',
        source: 'github',
        repo: 'OS2sandbox/memoctopus-mvp',
        branch: 'upstream-fix/entra',
        url: 'https://github.com/OS2sandbox/memoctopus-mvp/pull/125',
      }),
    )
    expect(git).toContainEqual(['fetch', 'origin', 'pull/125/head:refs/heads/upstream-fix/entra'])
    const create = calls.find((c) => c[1] === 'create')!
    expect(create).toEqual(
      expect.arrayContaining(['--kind', 'existing-branch', '--branch', 'upstream-fix/entra']),
    )
    expect(create[create.indexOf('--prompt') + 1]).toContain('Push nothing unless I say so')
  })

  it('says so in words when a branch cannot be fetched', async () => {
    const launcher = dashLauncher({
      reposOf: async () => [],
      run: async (args) =>
        args[0] === 'projects' ? JSON.stringify([{ id: 'p2', path: '/work/memo' }]) : '{}',
      git: async (_cwd, args) => {
        if (args[0] === 'rev-parse' || args[0] === 'fetch') throw new Error('not found')
        return ''
      },
    })
    await expect(
      launcher.start(item('b', { kind: 'branch', source: 'sessions', branch: 'gone' }), 'p2'),
    ).rejects.toThrow('The branch gone is not on this machine')
  })

  it("is told the person's own words when they clarified it", async () => {
    const { launcher, calls } = setup([{ id: 'p2', path: '/work/memo' }])
    await launcher.start(item('m', { source: 'mail', kind: 'message' }), 'p2', 'Only the PDF.')
    const create = calls.find((c) => c[1] === 'create')!
    expect(create[create.indexOf('--prompt') + 1]).toBe('Only the PDF.')
  })

  it("starts in the repository's project, on the item's own branch, and brings Dash forward", async () => {
    const { launcher, calls } = setup([
      { id: 'p1', path: '/work/other' },
      { id: 'p2', path: '/work/memo' },
    ])
    const review = item('r', {
      kind: 'review',
      source: 'github',
      title: 'Review fix(auth)',
      repo: 'OS2sandbox/memoctopus-mvp',
      branch: 'fix-auth',
    })
    expect(await launcher.start(review)).toEqual({ taskId: 't9', created: true })
    const create = calls.find((c) => c[1] === 'create')!
    expect(create).toEqual(
      expect.arrayContaining([
        '--project',
        'p2',
        '--kind',
        'existing-branch',
        '--branch',
        'fix-auth',
      ]),
    )
    expect(create[create.indexOf('--prompt') + 1]).toBe(briefOf(review))
    expect(calls.at(-1)).toEqual(['tasks', 'open', 't9'])
  })

  it('opens a Dash task, and says why when no project fits', async () => {
    const { launcher, calls } = setup([])
    await launcher.start(
      item('dash:abc', { signalId: 'dash:abc', kind: 'dash-task', source: 'dash' }),
    )
    expect(calls).toEqual([['tasks', 'open', 'abc']])
    await expect(launcher.start(item('x', { repo: 'a/b' }))).rejects.toBeInstanceOf(DashRefusal)
  })

  it('offers every Dash project, the one the item belongs in first, and starts in the one picked', async () => {
    const { launcher, calls } = setup([
      { id: 'p1', name: 'Website', path: '/work/other' },
      { id: 'p2', name: 'memoctopus-mvp', path: '/work/memo' },
    ])
    // A mail has no repository; its Radar project names one.
    const mail = item('mail:1', { source: 'mail', kind: 'message', project: 'Memoctopus' })
    expect(await launcher.choices(mail)).toEqual({
      projects: [
        { id: 'p2', name: 'memoctopus-mvp' },
        { id: 'p1', name: 'Website' },
      ],
      suggested: 'p2',
      tasks: [],
    })
    await launcher.start(mail, 'p1')
    expect(calls.find((c) => c[1] === 'create')).toEqual(
      expect.arrayContaining(['--project', 'p1']),
    )
    await expect(launcher.start(item('x', { source: 'mail' }))).rejects.toThrow(/Pick one/)
  })

  it('archives the task on Done, and restores it only when Dash has it archived', async () => {
    const archived = setup([], true)
    await archived.launcher.archive('abc')
    await archived.launcher.restore('dash:abc')
    expect(archived.calls).toEqual([
      ['tasks', 'archive', 'abc'],
      ['tasks', 'get', 'abc'],
      ['tasks', 'restore', 'abc'],
    ])
    const active = setup([], false)
    await active.launcher.restore('dash:abc')
    expect(active.calls).toEqual([['tasks', 'get', 'abc']])
  })
})

describe('finished work', () => {
  it('notices a merge or push written since the last read, not one in old history', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radar-shipped-'))
    await mkdir(join(dir, 'p'))
    const file = join(dir, 'p', 's.jsonl')
    const tool = (command: string) =>
      `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } })}\n`
    await writeFile(file, tool('gh pr merge 12 --squash'))
    const reader = attentionReader({ projectsDir: dir, git: async () => '' })
    const first = await reader.read({}, NOW)
    expect(first.shipped).toBe(false)
    await appendFile(file, tool('ls'))
    const quiet = await reader.read(first.read, NOW)
    expect(quiet.shipped).toBe(false)
    await appendFile(file, tool('git push -u origin feat'))
    expect((await reader.read(quiet.read, NOW)).shipped).toBe(true)
  })
})

describe('the person placing an item', () => {
  it('beats the projects file and the curator, and can take it out of every project', () => {
    const signal = {
      id: 'mail:1',
      source: 'mail' as const,
      kind: 'follow-up' as const,
      title: 'Offer',
      at: '2026-11-20T08:00:00Z',
      version: 'v1',
      email: 'anna@kunde.dk',
      waiting: true,
    }
    const config = parseRadarConfig('projects:\n  - name: Kunde\n    mail: [kunde.dk]\n')
    const base: RadarState = {
      ...EMPTY_STATE,
      signals: { mail: [signal] },
      curation: { ...EMPTY_STATE.curation, assign: { 'mail:1': 'Curated' } },
    }
    const projectOfIt = (s: RadarState) => {
      const v = rank(s, NOW, config)
      return [...v.followUps, ...v.waiting][0]?.project
    }
    expect(projectOfIt(base)).toBe('Kunde')
    expect(projectOfIt(applyPlacement(base, 'mail:1', 'Mine'))).toBe('Mine')
    expect(projectOfIt(applyPlacement(base, 'mail:1', ''))).toBeUndefined()
  })
})

describe('the record of finished work', () => {
  it("appends to this machine's file for the month, never a machine-local one", async () => {
    const root = await mkdtemp(join(tmpdir(), 'radar-done-'))
    const machine = machineName('Nikolajs-MacBook-Pro.local')
    expect(machine).toBe('nikolajs-macbook-pro')
    const write = doneLogWriter(root, machine)
    const line = (id: string, at: string): DoneLine => ({ event: 'closed', at, id })
    await write([line('a', '2026-12-01T10:00:00Z')])
    await write([line('b', '2026-12-02T10:00:00Z'), line('c', '2027-01-01T10:00:00Z')])
    const december = await readFile(
      join(root, 'Radar/done/2026-12.nikolajs-macbook-pro.jsonl'),
      'utf8',
    )
    expect(
      december
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).id),
    ).toEqual(['a', 'b'])
    expect(
      await readFile(join(root, 'Radar/done/2027-01.nikolajs-macbook-pro.jsonl'), 'utf8'),
    ).toContain('"id":"c"')
  })
})

it.each([
  ['the tidy-up', CURATE_SYSTEM],
  ['the case keeper', KEEP_SYSTEM],
  ['triage', TRIAGE_SYSTEM],
  ['the new-task writer', TASK_NOTE_SYSTEM],
  ['the connected tools', REPORT_SYSTEM],
])('%s is told to answer in the one form its run may run', (_name, system) => {
  expect(system).toContain(ANSWER_FORM)
})
