import { expect, test } from 'vitest'
import { cn } from '../cn'

test('a type role replaces the size, line height and ink a component set', () => {
  // A link Button's own classes, then a caller's role: the role's caption, not the
  // button's primary text-sm, as `text-xs text-muted-foreground` would have been.
  expect(cn('text-sm leading-none font-medium text-primary', 'type-caption font-normal')).toBe(
    'type-caption font-normal',
  )
  // A role with a weight replaces the weight too.
  expect(cn('font-medium', 'type-title leading-tight')).toBe('type-title leading-tight')
  // A class after the role still wins over it.
  expect(cn('type-caption', 'text-foreground')).toBe('type-caption text-foreground')
})
