import { expect, expectTypeOf, test } from 'vitest'
import { parseTaskFile, serializeTaskFile, type TaskCreateDraft } from '@holi/shared'
import type { CreateTaskInput } from '../main/capabilities'

test('a task made from a thread or an event is a create input', () => {
  expectTypeOf<TaskCreateDraft>().toExtend<CreateTaskInput>()
})

test('task source metadata survives task edits and rejects malformed scopes', () => {
  const source = {
    kind: 'calendar-event' as const,
    provider: 'limited-calendar',
    account: 'work',
    vault: 'ada/notes',
    id: 'event-1',
    calendarId: 'primary',
    start: '2026-03-15T10:00:00Z',
    allDay: false,
    recurrenceId: 'original-2026-03-15',
  }
  const task = parseTaskFile(
    serializeTaskFile({ status: 'todo', tags: [], assignees: [], description: 'Review', source }),
    'task.review.md',
  )
  const edited = parseTaskFile(serializeTaskFile({ ...task, status: 'done' }), task.path)

  expect(edited.source).toEqual(source)
  expect(() =>
    parseTaskFile(
      '---\nstatus: todo\nholiSource:\n  kind: mail-thread\n  provider: google\n  account: ""\n  vault: ada/notes\n  id: thread-1\n---\n',
      'task.bad.md',
    ),
  ).toThrow(/source.account must be a non-empty string/)
})

test('preserves custom source metadata on legacy tasks', () => {
  const task = parseTaskFile('---\nsource: email\n---\nCheck mail', 'task.legacy.md')
  expect(parseTaskFile(serializeTaskFile(task), task.path).extra).toEqual({ source: 'email' })
})
