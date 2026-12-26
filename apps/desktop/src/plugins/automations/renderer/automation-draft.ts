import { useMemo } from 'react'
import { triggerOfCron, type ScheduleTrigger, type Trigger } from '@holi/shared'
import { type ScheduleSummary } from './schedules-cap'

export interface Draft {
  name: string
  active: boolean
  triggers: ScheduleTrigger[]
  on: Trigger[]
  holi?: string
  model?: string
  allow: string[]
  catchUpMinutes?: number
  prompt: string
}

function blankDraft(holi?: string): Draft {
  return {
    name: '',
    active: true,
    triggers: [{ kind: 'weekdays', time: '09:00' }],
    on: [],
    ...(holi === undefined ? {} : { holi }),
    allow: [],
    prompt: '',
  }
}

/** @public */
export function draftOf(s: ScheduleSummary): Draft {
  return {
    name: s.name,
    active: s.status === 'on' || s.waiting === true,
    triggers: (s.crons ?? []).map(triggerOfCron),
    on: s.on ?? [],
    ...(s.holi === undefined ? {} : { holi: s.holi }),
    ...(s.model === undefined ? {} : { model: s.model }),
    allow: s.allow ?? [],
    ...(s.catchUpMinutes === undefined ? {} : { catchUpMinutes: s.catchUpMinutes }),
    prompt: s.prompt ?? '',
  }
}

export const same = (a: Draft, b: Draft): boolean => JSON.stringify(a) === JSON.stringify(b)

export function useInitialDraft(summary: ScheduleSummary | undefined, holi?: string): Draft {
  return useMemo(
    () => (summary === undefined ? blankDraft(holi) : draftOf(summary)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [summary === undefined ? `new:${holi ?? ''}` : JSON.stringify(summary)],
  )
}
