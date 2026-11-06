/**
 * The dock's small chat reads a session's latest exchange from the tail of
 * its transcript: the person's last prompt, the reply since, and what the
 * agent is doing when it has not said anything yet.
 */
import { expect, test } from 'vitest'
import { readExchange } from '../main/claude/exchange'

const user = (content: unknown, extra: object = {}) =>
  JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content }, ...extra })
const toolResult = () =>
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })
const assistant = (...content: object[]) =>
  JSON.stringify({ type: 'assistant', message: { content } })
const text = (t: string) => ({ type: 'text', text: t })
const tool = (name: string, input: object = {}) => ({ type: 'tool_use', name, input })

test('the last prompt and the reply since it', () => {
  expect(
    readExchange([
      user('first'),
      assistant(text('old reply')),
      user('Fix the sync push'),
      assistant(text('Looking.'), tool('Read', { file_path: '/v/push.ts' })),
      toolResult(),
      assistant(text('Done: a save now waits.')),
    ]),
  ).toEqual({
    prompt: 'Fix the sync push',
    reply: 'Done: a save now waits.',
    activity: null,
  })
})

test('mid-turn, what it is doing after its last words', () => {
  expect(
    readExchange([user('Tidy the notes'), assistant(tool('Edit', { file_path: '/v/notes/a.md' }))]),
  ).toEqual({ prompt: 'Tidy the notes', reply: null, activity: 'Editing a.md' })
  expect(
    readExchange([user('x'), assistant(tool('Bash', { description: 'Run the tests' }))]).activity,
  ).toBe('Running: Run the tests')
})

test("what Claude Code writes itself is not the person's prompt", () => {
  const ex = readExchange([
    user('Real ask'),
    user('<command-name>/clear</command-name>'),
    user('<system-reminder>x</system-reminder>'),
    user('Caveat: the messages below…'),
    user('meta', { isMeta: true }),
    JSON.stringify({
      type: 'user',
      origin: { kind: 'task-notification' },
      message: { content: 'done' },
    }),
    assistant(text('Answer')),
  ])
  expect(ex.prompt).toBe('Real ask')
  expect(ex.reply).toBe('Answer')
})

test('sub-agents and unreadable lines are skipped', () => {
  expect(
    readExchange([
      user('Ask'),
      '{not json',
      JSON.stringify({
        type: 'assistant',
        isSidechain: true,
        message: { content: [text('inner')] },
      }),
      JSON.stringify({ type: 'summary' }),
      assistant(text('Outer')),
    ]),
  ).toEqual({ prompt: 'Ask', reply: 'Outer', activity: null })
})

test('a transcript with no prompt yet', () => {
  expect(readExchange([])).toEqual({ prompt: null, reply: null, activity: null })
})
