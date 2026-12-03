import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/** The text a type role in index.css sets, so a role in a caller's className
 *  replaces a component's own size, line height and ink (and, for the roles
 *  with a weight, its weight) as the classes it stands for would. A class
 *  after the role (`type-caption text-foreground`, `font-normal`) still wins. */
const ROLE_TEXT = ['font-size', 'leading', 'text-color'] as const

/** tailwind-merge, told about the theme's own sizes: without it `text-nav`
 *  reads as a colour, and a component's `text-sm` would survive beside it. */
const twMerge = extendTailwindMerge<'type-role' | 'type-role-weighted' | 'type-role-title'>({
  extend: {
    theme: { text: ['nav'] },
    classGroups: {
      'type-role': ['type-caption', 'type-label', 'type-body'],
      'type-role-weighted': ['type-eyebrow', 'type-heading'],
      'type-role-title': ['type-title'],
    },
    conflictingClassGroups: {
      'type-role': [...ROLE_TEXT, 'type-role-weighted', 'type-role-title'],
      'type-role-weighted': [...ROLE_TEXT, 'font-weight', 'type-role', 'type-role-title'],
      'type-role-title': [
        ...ROLE_TEXT,
        'font-weight',
        'tracking',
        'type-role',
        'type-role-weighted',
      ],
    },
  },
})

/** The one class-merge helper. clsx composes; tailwind-merge lets a caller's
 *  className override a component's default deterministically (last wins). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
