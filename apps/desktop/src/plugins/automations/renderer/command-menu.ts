import { atom } from 'jotai'
import { Plus, Zap } from 'lucide-react'
import type { CommandMenuEntry } from '@/plugin-api'
import { automationsAtom, canAddAutomationAtom, selectAutomationAtom } from './state'

const ONE = 'automation:'

export const automationMenuEntriesAtom = atom((get): readonly CommandMenuEntry[] => [
  {
    id: 'list',
    label: 'Automations',
    group: 'go',
    icon: Zap,
    keywords: ['schedule', 'recurring', 'cron'],
  },
  ...(get(canAddAutomationAtom)
    ? [
        {
          id: 'new',
          label: 'New automation',
          group: 'action',
          icon: Plus,
          keywords: ['schedule', 'recurring'],
        },
      ]
    : []),
  ...get(automationsAtom).map((a): CommandMenuEntry => ({
    id: `${ONE}${a.path}`,
    label: a.name,
    group: 'Automations',
    icon: Zap,
    keywords: ['automation', 'schedule'],
    detail: a.status === 'on' ? (a.when ?? 'Active') : 'Off',
  })),
])

export const runAutomationMenuEntryAtom = atom(null, (_get, set, id: string): void => {
  set(selectAutomationAtom, id.startsWith(ONE) ? id.slice(ONE.length) : id)
})
