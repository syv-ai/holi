export const STOP_WAIT_MS = 30_000

export interface UnstoppedRun {
  id: string
  message: string
}

export async function within<T>(
  work: Promise<T>,
  waitMs: number,
  late = 'The agent did not answer in time.',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(late)), waitMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function stopRuns(args: {
  ids: readonly string[]
  stop(id: string): Promise<void>
  listed(): Promise<readonly { id: string }[]>
  waitMs?: number
}): Promise<UnstoppedRun[]> {
  const waitMs = args.waitMs ?? STOP_WAIT_MS
  const answers = await Promise.all(
    args.ids.map((id) =>
      within(args.stop(id), waitMs).then(
        () => null,
        (error: unknown) => ({
          id,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    ),
  )
  const unstopped = answers.filter((answer) => answer !== null)
  if (unstopped.length === 0) return []
  const live = await within(args.listed(), waitMs).catch(() => null)
  return live === null ? unstopped : unstopped.filter(({ id }) => live.some((s) => s.id === id))
}
