import { useCallback, useEffect, useState } from 'react'
import { trpc } from '@/lib/trpc'

export type ReleaseNotesAnswer = Awaited<ReturnType<typeof trpc.updates.notes.query>>

/**
 * A release's notes (docs/features/updates.md), asked for the first time they
 * are `shown` and kept while the version stays the same. GitHub not answering
 * is forgotten when they are hidden, so the next showing asks again, and
 * `retry` asks again now. `answer` is `undefined` while it is on its way.
 */
export function useReleaseNotes(
  version: string,
  shown: boolean,
): { answer: ReleaseNotesAnswer | undefined; retry: () => void } {
  const [answer, setAnswer] = useState<{ version: string; answer: ReleaseNotesAnswer } | null>(null)
  const current = answer?.version === version ? answer.answer : undefined

  useEffect(() => {
    if (!shown && current?.kind === 'unreachable') setAnswer(null)
  }, [shown, current])

  useEffect(() => {
    if (!shown || current !== undefined) return
    let live = true
    const settle = (found: ReleaseNotesAnswer) => {
      if (live) setAnswer({ version, answer: found })
    }
    trpc.updates.notes
      .query({ version })
      .then(settle)
      .catch(() => settle({ kind: 'unreachable' }))
    return () => {
      live = false
    }
  }, [shown, current, version])

  const retry = useCallback(() => setAnswer(null), [])
  return { answer: current, retry }
}
