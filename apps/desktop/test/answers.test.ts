import { expect, it } from 'vitest'
import { createAnswers } from '../src/main/bridge/answers'

const VAULT = 'owner/repo'
const ARGV = ['google', 'send', '--to', 'ada@syv.ai']
const COMMAND = { argv: ARGV, stdin: 'Hello\n' }

function answered() {
  let time = 0
  const answers = createAnswers(() => time)
  const id = answers.accept(VAULT, COMMAND)
  return { answers, id, later: (ms: number) => (time += ms) }
}

it('an answer counts once, for its own command', () => {
  const { answers, id } = answered()
  expect(answers.take(id, VAULT, ARGV, COMMAND.stdin)).toBe(true)
  expect(answers.take(id, VAULT, ARGV, COMMAND.stdin)).toBe(false)
  expect(answers.take(null, VAULT, ARGV, null)).toBe(false)
})

it.each([
  ['another vault', 'owner/other', ARGV, COMMAND.stdin],
  ['another recipient', VAULT, [...ARGV.slice(0, 3), 'grace@syv.ai'], COMMAND.stdin],
  ['words split in another way', VAULT, ['google send', ...ARGV.slice(2)], COMMAND.stdin],
  ['another text', VAULT, ARGV, 'Goodbye\n'],
  ['a command that reads no text', VAULT, ARGV, null],
])('an answer does not count for %s, and is used up', (_name, vault, argv, stdin) => {
  const { answers, id } = answered()
  expect(answers.take(id, vault, argv, stdin)).toBe(false)
  expect(answers.take(id, VAULT, ARGV, COMMAND.stdin)).toBe(false)
})

it('an answer runs out', () => {
  const { answers, id, later } = answered()
  later(60 * 60_000)
  expect(answers.take(id, VAULT, ARGV, COMMAND.stdin)).toBe(false)
})

it('does not restore an unused provider send approval after restart', () => {
  const argv = [
    'mail',
    'send',
    '--provider',
    'open-standards',
    '--account',
    'work',
    '--to',
    'ada@example.test',
    '--subject',
    'Meeting',
  ]
  const id = createAnswers().accept(VAULT, { argv, stdin: 'Hello' })
  expect(createAnswers().take(id, VAULT, argv, 'Hello')).toBe(false)
})
