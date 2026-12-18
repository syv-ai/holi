import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const ROLE_TEXT = ['font-size', 'leading', 'text-color'] as const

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

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
