/**
 * What every Radar source is (docs/features/radar.md, Sources): a sweep that
 * says everything open right now, given what it said last time and where it
 * left off. Radar replaces that source's signals with the answer, so a sweep
 * never has to say what closed.
 */
import type { SweepResult } from '../../shared/merge'
import type { Signal, SourceId } from '../../shared/signal'

interface SweepInput {
  /** Where the last sweep left off, for a source that reads a stream. */
  cursor?: string
  /** What it said last time. */
  previous: readonly Signal[]
  now: number
}

export interface Collector {
  source: SourceId
  /** How often it is swept. */
  everyMs: number
  sweep(input: SweepInput): Promise<SweepResult>
}

export const MINUTE = 60_000

/** A failure in words. */
export const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))
