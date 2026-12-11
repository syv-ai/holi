import { describe, expect, test } from 'vitest'
import {
  addableKey,
  fieldList,
  frontmatterRows,
  frontmatterSchema,
  isFieldSet,
  type FieldSpec,
} from '../src/frontmatter-schema'
import { editYamlMapping } from '../src/yaml-document'

const CLAIMED: readonly FieldSpec[] = [
  { key: 'state', kind: { kind: 'enum', options: ['open', 'shut'] }, required: true },
  { key: 'when', kind: { kind: 'stamp' } },
  { key: 'rank', kind: { kind: 'text' }, hidden: true },
]

describe('frontmatterSchema', () => {
  test('a task file gets the task vocabulary', () => {
    const schema = frontmatterSchema('projects/task.fix-login.md')!
    expect(schema.map((f) => f.key)).toEqual([
      'status',
      'priority',
      'start',
      'due',
      'estimate',
      'reminder',
      'recurrence',
      'tags',
      'assignees',
      'order',
    ])
    expect(schema.find((f) => f.key === 'status')!.kind).toEqual({
      kind: 'enum',
      options: ['backlog', 'todo', 'doing', 'review', 'done'],
    })
  })

  test("a claimed file gets its claim's fields", () => {
    expect(frontmatterSchema('projects/thing.md', CLAIMED)).toBe(CLAIMED)
  })

  test('a note has tags, and no title or created date', () => {
    const schema = frontmatterSchema('notes/meeting.md')!
    expect(schema.map((f) => f.key)).toEqual(['tags'])
  })

  test('the agent surface has no schema at all, so it shows YAML', () => {
    expect(frontmatterSchema('AGENTS.md')).toBeNull()
    expect(frontmatterSchema('.claude/skills/theme/SKILL.md')).toBeNull()
    expect(frontmatterSchema('CLAUDE.md')).toBeNull()
    expect(frontmatterSchema('USER.local.md')).toBeNull()
  })

  test('hidden paths and non-markdown have none either', () => {
    expect(frontmatterSchema('.holi/apps/retro/app.yaml')).toBeNull()
    expect(frontmatterSchema('notes/data.json')).toBeNull()
  })
})

describe('frontmatterRows', () => {
  const schema = CLAIMED

  test('shows every schema row whether the file has it or not', () => {
    expect(frontmatterRows(schema, ['state']).map((f) => f.key)).toEqual(['state', 'when'])
  })

  test('hides a hidden field', () => {
    expect(frontmatterRows(schema, ['rank']).map((f) => f.key)).not.toContain('rank')
  })

  test('unknown keys follow, as text, in the order the file has them', () => {
    const rows = frontmatterRows(schema, ['zzz', 'title', 'state'])
    expect(rows.slice(-2).map((f) => f.key)).toEqual(['zzz', 'title'])
    expect(rows.at(-1)!.kind).toEqual({ kind: 'text' })
  })
})

describe('editYamlMapping', () => {
  test('sets a key without disturbing the rest', () => {
    expect(editYamlMapping('status: todo\ndue: 2026-08-25\n', { priority: 'high' })).toBe(
      'status: todo\ndue: 2026-08-25\npriority: high\n',
    )
  })

  test('undefined deletes the key rather than writing a null', () => {
    expect(editYamlMapping('status: todo\ndue: 2026-08-25\n', { due: undefined })).toBe(
      'status: todo\n',
    )
  })

  test('clearing the last key leaves nothing, not a literal {}', () => {
    expect(editYamlMapping('status: todo\n', { status: undefined })).toBe('')
  })

  test('keeps comments and key order through a write', () => {
    const before = '# what this task is for\nstatus: todo\n\n# when\ndue: 2026-08-25\n'
    const after = editYamlMapping(before, { status: 'doing' })
    expect(after).toContain('# what this task is for')
    expect(after).toContain('# when')
    expect(after.indexOf('status:')).toBeLessThan(after.indexOf('due:'))
  })

  test('keeps nested structure it was not asked about', () => {
    const before = 'recurrence:\n  frequency: weekly\n  weekdays:\n    - mon\n'
    expect(editYamlMapping(before, { status: 'todo' })).toContain('    - mon')
  })

  test('returns the text unchanged when there is nothing to edit into', () => {
    const broken = 'status: "unterminated\n'
    expect(editYamlMapping(broken, { status: 'todo' })).toBe(broken)
    expect(editYamlMapping('- a list\n- not a map\n', { status: 'todo' })).toBe(
      '- a list\n- not a map\n',
    )
  })

  test('writes a nested map as real YAML, not as a flow object', () => {
    expect(editYamlMapping('status: todo\n', { recurrence: { frequency: 'weekly' } })).toBe(
      'status: todo\nrecurrence:\n  frequency: weekly\n',
    )
  })
})

describe('reading a value for its control', () => {
  test('an empty list, an empty string and a null are not set; anything else is', () => {
    expect([undefined, null, '', []].map(isFieldSet)).toEqual([false, false, false, false])
    expect([0, false, 'x', ['a']].map(isFieldSet)).toEqual([true, true, true, true])
  })

  test('a hand-written single tag is a list of one, and non-strings are dropped', () => {
    expect(fieldList('ops')).toEqual(['ops'])
    expect(fieldList('  ')).toEqual([])
    expect(fieldList(['a', 3, 'b', null])).toEqual(['a', 'b'])
    expect(fieldList({ a: 1 })).toEqual([])
  })
})

test('a key the block already has, a schema key, or YAML syntax is not addable', () => {
  const schema = CLAIMED
  expect(addableKey(' source ', [], schema)).toBe('source')
  expect(addableKey('title', ['title'], schema)).toBeNull()
  expect(addableKey('when', [], schema)).toBeNull()
  expect(addableKey('rank', [], schema)).toBeNull()
  for (const bad of ['', 'a: b', '#x', '- x', '"x"']) expect(addableKey(bad, [], schema)).toBeNull()
})
