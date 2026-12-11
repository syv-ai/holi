import { useCallback, useEffect, useState } from 'react'
import { trpc } from '@/lib/trpc'

export type ReleaseNotesAnswer = Awaited<ReturnType<typeof trpc.updates.notes.query>>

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
