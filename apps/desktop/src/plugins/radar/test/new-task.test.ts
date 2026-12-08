/**
 * Adding work: a quick note becomes a task an agent wrote up, in the project
 * the person chose and never one the agent picks; a note no agent writes is
 * saved as it stands, so nothing typed is lost; a task Radar makes is tagged
 * and placed in its project.
 */
import { describe, expect, it, vi } from 'vitest'
import { taskAdder, withFrontmatter } from '../main/add-task'
import { createTaskWriter, type TaskWriterDeps } from '../main/task-writer'
import { NO_PROJECT, withNamed, type ProjectRow } from '../shared/project-rank'
import { draftOfNote, parseTaskDraft, type TaskDraft } from '../shared/task-note'

describe('the answer', () => {
  it('keeps what it can check and drops the rest', () => {
    expect(
      parseTaskDraft(
        JSON.stringify({
          title: '  Send   Adam the offer ',
          description: 'The revised one.',
          due: 'Friday',
          who: 'Adam',
          urgent: 'yes',
          project: 'Elsewhere',
        }),
      ),
    ).toEqual({
      title: 'Send Adam the offer',
      description: 'The revised one.',
      who: 'Adam',
      urgent: false,
    })
    expect(parseTaskDraft('{"title":"x","due":"2026-12-04","urgent":true}')).toEqual({
      title: 'x',
      due: '2026-12-04',
      urgent: true,
    })
  })

  it('refuses what is not a task, so the run hears it', () => {
    expect(() => parseTaskDraft('nope')).toThrow('not JSON')
    expect(() => parseTaskDraft('{"description":"x"}')).toThrow('needs a title')
  })
})

describe('a note saved as it stands', () => {
  it.each([
    ['call the bank', { title: 'call the bank', urgent: false }],
    ['!call the bank', { title: 'call the bank', urgent: true }],
    [
      'call the bank\nabout the loan',
      { title: 'call the bank', description: 'call the bank\nabout the loan', urgent: false },
    ],
  ])('%j', (note, draft) => {
    expect(draftOfNote(note)).toEqual(draft)
  })
})

describe('the writer', () => {
  function setup(over: Partial<TaskWriterDeps> = {}) {
    const made: { draft: TaskDraft; project: string | undefined }[] = []
    const stopped: string[] = []
    const launches: Parameters<TaskWriterDeps['launch']>[0][] = []
    const writer = createTaskWriter({
      launch: async (args) => {
        launches.push(args)
        return { ok: true, sessionId: 'run1' }
      },
      stop: async (s) => stopped.push(s),
      provider: async () => 'claude',
      model: async () => '',
      prompt: async (note, project) => `${project ?? '-'}: ${note}`,
      create: async (draft, project) => {
        made.push({ draft, project })
        return { path: 'Tasks/x.md' }
      },
      now: () => Date.parse('2026-12-01T09:00:00Z'),
      changed: () => undefined,
      log: () => undefined,
      ...over,
    })
    return { writer, made, stopped, launches }
  }

  it('shows the note while a run writes it, and makes the task in the chosen project', async () => {
    const { writer, made, stopped, launches } = setup()
    await writer.write('send Adam the offer', 'Memoctopus')
    expect(writer.pending()).toEqual([
      {
        key: 'w1',
        note: 'send Adam the offer',
        project: 'Memoctopus',
        at: '2026-12-01T09:00:00.000Z',
      },
    ])
    expect(launches[0]!.prompt).toBe('Memoctopus: send Adam the offer')
    expect(launches[0]!.allow).toContain('Bash(holi radar task:*)')
    expect(launches[0]!.deny).toEqual(expect.arrayContaining(['Edit', 'Write']))
    await expect(writer.answer('other', '{"title":"x"}')).rejects.toThrow('only a run')
    await writer.answer('run1', '{"title":"Send Adam the revised offer"}')
    expect(made).toEqual([
      { draft: { title: 'Send Adam the revised offer', urgent: false }, project: 'Memoctopus' },
    ])
    expect(writer.pending()).toEqual([])
    expect(stopped).toEqual(['run1'])
    writer.dispose()
  })

  it('saves the note as it stands when the run stops without answering', async () => {
    const { writer, made } = setup()
    await writer.write('!call the bank', undefined)
    writer.turnEnded('run1')
    await vi.waitFor(() => expect(made).toHaveLength(1))
    expect(made[0]).toEqual({ draft: { title: 'call the bank', urgent: true }, project: undefined })
    expect(writer.pending()).toEqual([])
  })

  it.each([
    ['another agent', { provider: async () => 'codex' }],
    [
      'a run that would not start',
      { launch: async () => ({ ok: false as const, message: 'no agent' }) },
    ],
  ])('saves the note as it stands with %s', async (_, over) => {
    const { writer, made, launches } = setup(over)
    await writer.write('call the bank', 'Holi')
    expect(made).toEqual([{ draft: { title: 'call the bank', urgent: false }, project: 'Holi' }])
    expect(launches).toHaveLength(0)
  })

  it('keeps a note being written when the vault closes', async () => {
    const { writer, made } = setup()
    await writer.write('call the bank', undefined)
    writer.dispose()
    await vi.waitFor(() => expect(made).toHaveLength(1))
  })
})

describe('making the task', () => {
  it('tags it, marks what is urgent and due, and places it in its project', async () => {
    const created: unknown[] = []
    const placed: [string, string][] = []
    const annotated: [string, Record<string, string>][] = []
    let swept = 0
    const add = taskAdder({
      createTask: async (args) => {
        created.push(args)
        return { path: 'Tasks/call.md' }
      },
      taskFolder: async () => 'Tasks',
      annotate: async (path, fields) => void annotated.push([path, fields]),
      place: async (id, project) => placed.push([id, project]),
      sweep: () => void swept++,
    })
    await add({ title: 'Call Anna', who: 'Anna', due: '2026-12-04', urgent: true }, 'Holi')
    expect(created).toEqual([
      {
        title: 'Call Anna',
        folder: 'Tasks',
        description: 'For Anna.',
        extra: { tags: ['radar'], priority: 'urgent', due: '2026-12-04' },
      },
    ])
    expect(placed).toEqual([['tasks:Tasks/call.md', 'Holi']])
    // Who waits is the task's own, where the tasks source reads it.
    expect(annotated).toEqual([['Tasks/call.md', { who: 'Anna' }]])
    await add({ title: 'Loose', urgent: false }, undefined)
    expect(placed).toHaveLength(1)
    expect(annotated).toHaveLength(1)
    expect(swept).toBe(2)
  })
})

describe('a named project with nothing open', () => {
  it('is a column after the ones with work, once, whatever its case', () => {
    const row = (name: string): ProjectRow => ({
      name,
      items: [],
      score: 1,
      urgent: 0,
      open: 1,
      waiting: 0,
      waitingOnYou: [],
      toChase: [],
    })
    expect(
      withNamed([row('Holi')], ['holi', 'Memoctopus', 'Memoctopus', NO_PROJECT]).map((r) => r.name),
    ).toEqual(['Holi', 'Memoctopus', NO_PROJECT])
  })
})

describe('a key set in a task file', () => {
  it('goes into its frontmatter, the rest kept as written', () => {
    const text = '---\nstatus: todo # mine\ntags:\n  - radar\n---\n\n# Call Anna\n\nBody.\n'
    expect(withFrontmatter(text, { who: 'Anna' })).toBe(
      '---\nstatus: todo # mine\ntags:\n  - radar\nwho: Anna\n---\n\n# Call Anna\n\nBody.\n',
    )
    expect(withFrontmatter('# Bare\n', { who: 'Anna' })).toBe('---\nwho: Anna\n---\n# Bare\n')
  })
})
