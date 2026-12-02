/**
 * The focus harness: the projects file read without ever throwing, time
 * counted once however many agents ran, prompts read from where the last
 * read stopped, and focus blocks that only the person starts and ends.
 */
import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import { attentionReader } from '../main/attention'
import { createRadar } from '../main/radar'
import { parseRadarConfig, personOf, projectOf } from '../shared/projects'
import { attentionBetween, review, switchesBetween } from '../shared/review'
import { EMPTY_STATE, type RadarState } from '../shared/signal'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const MIN = 60_000

const CONFIG = parseRadarConfig(`
projects:
  - name: Holi
    repos: [syv-ai/holi]
    folders: [~/Developer/holi]
    keywords: [holi]
  - name: Kunde
    mail: [kunde.dk]
    discord: ['123']
    vault: [Kunde]
people:
  - name: Anna Berg
    aliases: [anna@kunde.dk, annab]
`)

describe('projects file', () => {
  it('matches the strongest clue first', () => {
    expect(projectOf(CONFIG, { repo: 'Syv-AI/Holi' })).toBe('Holi')
    expect(projectOf(CONFIG, { folder: '/Users/me/Developer/holi/apps' })).toBe('Holi')
    expect(projectOf(CONFIG, { folder: '/Users/me/Developer/holi-old' })).toBeNull()
    expect(projectOf(CONFIG, { email: 'bo@kunde.dk' })).toBe('Kunde')
    expect(projectOf(CONFIG, { channel: '123' })).toBe('Kunde')
    expect(projectOf(CONFIG, { path: 'Kunde/notes.md' })).toBe('Kunde')
    expect(projectOf(CONFIG, { title: 'Holi standup' })).toBe('Holi')
    expect(projectOf(CONFIG, { title: 'Holiday' })).toBeNull()
  })

  it('names one person however they are spelled', () => {
    expect(personOf(CONFIG, 'annab')).toBe('Anna Berg')
    expect(personOf(CONFIG, 'Bo ')).toBe('Bo')
  })

  it('drops what it cannot read, and says so', () => {
    expect(parseRadarConfig('projects: [{repos: [a/b]}]').warnings).toEqual([
      'A project has no name',
    ])
    expect(parseRadarConfig(': : :').warnings[0]).toContain('is not YAML')
    expect(parseRadarConfig(null).projects).toEqual([])
  })
})

describe('time', () => {
  const at = (minutes: number, k: string) => ({ t: NOW - 120 * MIN + minutes * MIN, k })

  it('counts wall-clock time once, towards the prompt it follows', () => {
    // Two repos in parallel: 0 and 5 in Holi, 10 in Kunde's folder, then a
    // lone prompt an hour later.
    const events = [
      at(0, 'syv-ai/holi'),
      at(5, 'syv-ai/holi'),
      at(10, '/tmp/kunde'),
      at(70, 'syv-ai/holi'),
    ]
    const time = attentionBetween(events, CONFIG, NOW - 3 * 60 * MIN, NOW)
    expect(time.get('Holi')).toBe(10 * MIN + 5 * MIN)
    expect(time.get('kunde')).toBe(5 * MIN)
    expect(switchesBetween(events, CONFIG, NOW - 3 * 60 * MIN, NOW)).toBe(1)
  })

  it("puts the Claude app's throwaway chat folders in one bucket", () => {
    const scratch = (n: string) =>
      `/Users/me/Library/Application Support/Claude/scratch-workspaces/a/b/scratch-2026-11-27-${n}`
    const time = attentionBetween([at(0, scratch('aaa')), at(5, scratch('bbb'))], CONFIG, 0, NOW)
    expect([...time.keys()]).toEqual(['Claude app chats'])
  })

  it('adds focus blocks and meetings, and counts what closed', () => {
    const state: RadarState = {
      ...EMPTY_STATE,
      focusLog: [
        {
          title: 'Ship it',
          project: 'Holi',
          start: new Date(NOW - 60 * MIN).toISOString(),
          end: new Date(NOW - 20 * MIN).toISOString(),
          outcome: 'done',
        },
      ],
      meetings: [
        {
          title: 'Kunde sync',
          start: new Date(NOW - 3 * 60 * MIN).toISOString(),
          end: new Date(NOW - 150 * MIN).toISOString(),
        },
      ],
      closed: [{ id: 'x', title: 'x', source: 'github', at: new Date(NOW - MIN).toISOString() }],
    }
    const r = review(state, CONFIG, NOW)
    expect(r.week.find((p) => p.project === 'Holi')?.focus).toBe(40)
    expect(r.week.find((p) => p.project === 'Other meetings')?.meetings).toBe(30)
    expect(r.closedWeek).toBe(1)
    expect(r.focusWeekMinutes).toBe(40)
    expect(r.activeProjects).toBe(1)
  })
})

describe('attention', () => {
  const line = (o: Record<string, unknown>) => `${JSON.stringify(o)}\n`
  const prompt = (minutes: number, content: unknown, extra: Record<string, unknown> = {}) =>
    line({
      type: 'user',
      cwd: '/work/holi',
      timestamp: new Date(NOW - minutes * MIN).toISOString(),
      message: { content },
      ...extra,
    })

  it("keeps the person's own prompts, and reads only what was added", async () => {
    const dir = await mkdtemp(join(tmpdir(), 'radar-attention-'))
    await mkdir(join(dir, 'p'))
    const file = join(dir, 'p', 's.jsonl')
    await writeFile(
      file,
      prompt(30, 'fix the bug') +
        prompt(29, [{ type: 'tool_result', content: 'ok' }]) +
        prompt(28, '<command-name>/clear</command-name>') +
        prompt(27, 'meta', { isMeta: true }) +
        // Longer than anyone types: passed over unparsed.
        prompt(26, 'x'.repeat(70 * 1024)) +
        line({ type: 'assistant', timestamp: new Date(NOW).toISOString() }),
    )
    const reader = attentionReader({
      projectsDir: dir,
      git: async () => 'git@github.com:syv-ai/holi.git\n',
    })
    const first = await reader.read({}, NOW)
    expect(first.events).toEqual([{ t: NOW - 30 * MIN, k: 'syv-ai/holi' }])
    expect(first.more).toBe(false)
    await appendFile(file, prompt(5, [{ type: 'text', text: 'and the test' }]))
    const second = await reader.read(first.read, NOW)
    expect(second.events).toEqual([{ t: NOW - 5 * MIN, k: 'syv-ai/holi' }])
    expect((await reader.read(second.read, NOW)).events).toEqual([])
  })
})

describe('focus', () => {
  async function setup(initial: RadarState = EMPTY_STATE) {
    let value = initial
    const store: JsonFileStore<RadarState> = {
      read: async () => value,
      update: async (change) => (value = await change(value)),
    }
    const notices: string[] = []
    let now = NOW
    const radar = createRadar({
      store,
      collectors: [],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      now: () => now,
      emit: () => undefined,
      notify: (n) => void notices.push(n.title),
      morningHour: async () => -1,
      config: async () => CONFIG,
      log: () => undefined,
    })
    return { radar, notices, state: () => value, tick: (ms: number) => (now += ms) }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops short of the next meeting, unless the person sized it', async () => {
    const meeting = { title: 'Standup', start: new Date(NOW + 30 * MIN).toISOString() }
    const { radar } = await setup({ ...EMPTY_STATE, nextMeeting: meeting })
    const short = await radar.startFocus({ title: 'Holi docs' })
    expect(short.focus?.until).toBe(new Date(NOW + 25 * MIN).toISOString())
    expect(short.focus?.project).toBe('Holi')
    const sized = await radar.startFocus({ title: 'Holi docs', minutes: 90 })
    expect(sized.focus?.until).toBe(new Date(NOW + 90 * MIN).toISOString())
    radar.dispose()
  })

  it('asks how it went when time is up, and logs only what the person says', async () => {
    const { radar, notices, state, tick } = await setup()
    await radar.startFocus({ title: 'Write the offer', minutes: 30 })
    radar.changed()
    await vi.advanceTimersByTimeAsync(0)
    tick(30 * MIN)
    await vi.advanceTimersByTimeAsync(30 * MIN)
    expect(notices).toContain('Focus block over')
    expect((await radar.payload()).focus?.over).toBe(true)
    // Still running: nothing ends a block but the person.
    expect(state().focusLog).toEqual([])
    const kept = await radar.endFocus('continue')
    expect(kept.focus?.until).toBe(new Date(NOW + 55 * MIN).toISOString())
    tick(10 * MIN)
    const ended = await radar.endFocus('stopped')
    expect(ended.focus).toBeNull()
    expect(state().focusLog).toEqual([
      {
        title: 'Write the offer',
        start: new Date(NOW).toISOString(),
        end: new Date(NOW + 40 * MIN).toISOString(),
        outcome: 'stopped',
      },
    ])
    radar.dispose()
  })

  it("keeps today's plan in the person's order, leaving out what went", async () => {
    const { radar } = await setup()
    const p = await radar.plan(['gone', 'gone'])
    expect(p.today).toEqual([])
    radar.dispose()
  })
})
