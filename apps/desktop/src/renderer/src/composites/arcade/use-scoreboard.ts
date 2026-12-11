import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { trpc } from '@/lib/trpc'
import { sessionAtom } from '@/state/session'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'

import type { ArcadeMode } from './grid-arcade'
import {
  isScoresPath,
  parsePlayerScores,
  recordRun,
  scoresPath,
  serializePlayerScores,
  type PlayerScores,
} from './scoreboard'

const decoder = new TextDecoder()
const encoder = new TextEncoder()

export function useScoreboard(): {
  players: PlayerScores[]
  me: string | null
  record: (mode: ArcadeMode, score: number) => Promise<number | null>
} {
  const remote = useAtomValue(activeRemoteAtom)
  const viewer = useAtomValue(sessionAtom)
  const files = useAtomValue(snapshotAtom).files
  const [players, setPlayers] = useState<PlayerScores[]>([])

  const scoreFiles = useMemo(() => files.filter((file) => isScoresPath(file.path)), [files])
  const key = scoreFiles.map((f) => `${f.path}@${f.updatedAt}`).join('|')

  useEffect(() => {
    if (remote === null) {
      setPlayers([])
      return
    }
    let live = true
    void Promise.all(
      scoreFiles.map((file) =>
        trpc.files.read
          .query({ remote, path: file.path })
          .then((bytes) => parsePlayerScores(decoder.decode(bytes as unknown as Uint8Array)))
          .catch(() => null),
      ),
    ).then((read) => {
      if (live) setPlayers(read.filter((p): p is PlayerScores => p !== null))
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, key])

  const playersRef = useRef(players)
  playersRef.current = players

  const record = useCallback(
    async (mode: ArcadeMode, score: number): Promise<number | null> => {
      if (remote === null || !viewer) return null
      const mine =
        playersRef.current.find((p) => p.login.toLowerCase() === viewer.login.toLowerCase()) ?? null
      const next = recordRun(mine, viewer, mode, score, new Date().toISOString())
      if (next === null) return null
      await trpc.files.write.mutate({
        remote,
        path: scoresPath(viewer.login),
        bytes: encoder.encode(serializePlayerScores(next)),
      })
      setPlayers((all) => [
        ...all.filter((p) => p.login.toLowerCase() !== next.login.toLowerCase()),
        next,
      ])
      return score
    },
    [remote, viewer],
  )

  return { players, me: viewer?.login ?? null, record }
}
