import { oneLine, quoteIdentifier, runUnfinished } from '@holi/shared'
import { CapabilityError } from './capabilities/error'

const REMOVAL_WAIT_MS = 30_000

export interface EndedRuns {
  stopped: string[]
  gone: string[]
  failed: { id: string; message: string }[]
}

interface RecordedRun {
  id: string
  finishedAt?: string
  session?: 'needs-you' | 'working' | 'idle'
}

interface RunsOfRemoved {
  name: string
  path: string
  verb: 'deleted' | 'removed'
  starting: readonly Promise<unknown>[]
  runs(): Promise<readonly RecordedRun[]>
  stop(ids: readonly string[]): Promise<EndedRuns>
  stopped(ids: readonly string[]): Promise<void>
  waitMs?: number
}

export async function within<T>(work: Promise<T>, waitMs: number): Promise<T | 'late'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), waitMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function stopRunsOfRemoved(args: RunsOfRemoved): Promise<void> {
  const name = quoteIdentifier(args.name)
  const deadline = performance.now() + (args.waitMs ?? REMOVAL_WAIT_MS)
  const left = (): number => Math.max(0, deadline - performance.now())
  if ((await within(Promise.allSettled(args.starting), left())) === 'late') {
    throw new CapabilityError(
      'UNAVAILABLE',
      `A run of ${name} is still starting, so it was not ${args.verb}. Try again in a moment.`,
    )
  }
  const ids = (await args.runs())
    .filter((run) => runUnfinished(run.finishedAt, run.session))
    .map((run) => run.id)
  if (ids.length === 0) return
  const refused = (raw: string): CapabilityError => {
    const reason = oneLine(raw).replace(/[^.!?]$/, '$&.')
    return new CapabilityError(
      'UNAVAILABLE',
      `A run of ${name} may still be going, so it was not ${args.verb}. ${reason} Try again, or delete ${quoteIdentifier(args.path)} from the vault's folder yourself: that does not stop the run.`,
    )
  }
  const stopping = args.stop(ids).then(async (ended) => {
    if (ended.stopped.length > 0) await args.stopped(ended.stopped)
    return ended
  })
  const ended = await within(stopping, left()).catch((error: unknown) => {
    throw refused(error instanceof Error ? error.message : String(error))
  })
  if (ended === 'late') throw refused('The agent did not answer in time.')
  if (ended.failed.length > 0) throw refused(ended.failed[0]!.message)
}
