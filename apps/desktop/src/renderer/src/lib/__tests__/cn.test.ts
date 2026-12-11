import { expect, test } from 'vitest'
import { cn } from '../cn'

test('a type role replaces the size, line height and ink a component set', () => {
  expect(cn('text-sm leading-none font-medium text-primary', 'type-caption font-normal')).toBe(
    'type-caption font-normal',
  )
  expect(cn('font-medium', 'type-title leading-tight')).toBe('type-title leading-tight')
  expect(cn('type-caption', 'text-foreground')).toBe('type-caption text-foreground')
})
