import type { HoliMascot } from './holi'
import type { ScheduleDraft } from './schedule'
import type { TaskSource } from './types'

export type HabitDraft = Pick<ScheduleDraft, 'name' | 'crons' | 'prompt'> & { holi: string }

export interface HabitSummary {
  path: string
  name: string
  status: 'on' | 'off' | 'changed' | 'invalid'
  holi?: string
  when?: string
  nextRun?: string
  error?: string
}

export type HabitList = { schedules: HabitSummary[] } | { fault: string; message: string }

export interface VaultRun {
  holiCommands: boolean
  beyondRules: 'asks' | 'refused' | 'unchecked'
  reports: 'command' | 'last-message'
}

export interface PickableHoli {
  id: string
  name: string
  mascot?: HoliMascot
  color?: string
  status: 'approved' | 'new' | 'changed' | 'invalid'
  description?: string
}

export interface RenderedPdf {
  pdfPath: string
  vaultPath: string | null
  warnings: string[]
}

export interface TaskCreateDraft {
  title: string
  folder?: string
  description?: string
  source?: TaskSource
}
