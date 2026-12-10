import { useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
import { useAck } from '@/plugin-api'
import { agentSessionsAtom } from './state/sessions'
import {
  latestTurnsAtom,
  loadLatestTurnsAtom,
  loadTurnCountAtom,
  rangeKey,
  reviewTurnAtom,
  turnCountsAtom,
  turnReviewOpenAtom,
} from './state/turns'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function TurnChip({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const working =
    useAtomValue(agentSessionsAtom).find((s) => s.id === sessionId)?.state === 'working'
  const turn = useAtomValue(latestTurnsAtom)[sessionId] ?? null
  const counts = useAtomValue(turnCountsAtom)
  const loadLatest = useSetAtom(loadLatestTurnsAtom)
  const loadCount = useSetAtom(loadTurnCountAtom)
  const setReviewTurn = useSetAtom(reviewTurnAtom)
  const setOpen = useSetAtom(turnReviewOpenAtom)
  const wasWorking = useRef(working)
  const { ref: chipRef, ack } = useAck<HTMLButtonElement>()
  const acked = useRef<string | null>(null)

  useEffect(() => {
    const ended = wasWorking.current && !working
    wasWorking.current = working
    if (working) return
    if (ended || turn === null) void loadLatest()
  }, [working, turn, loadLatest])

  useEffect(() => {
    if (turn === null) return
    const key = rangeKey(turn)
    if (acked.current !== null && acked.current !== key) ack('bloom')
    acked.current = key
  }, [turn, ack])

  useEffect(() => {
    if (turn !== null) void loadCount(turn)
  }, [turn, loadCount])

  const count = turn === null ? undefined : counts[rangeKey(turn)]
  if (turn === null || count === undefined || count === 0) return null

  const files = `${count} ${count === 1 ? 'file' : 'files'}`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={chipRef}
          variant="link"
          data-turn-chip={sessionId}
          className="h-auto shrink-0 justify-start type-caption font-normal hover:text-foreground"
          onClick={() => {
            setReviewTurn(turn)
            setOpen(true)
          }}
        >
          Claude changed {files}
          {turn.overlapped === true && (
            <span className="text-muted-foreground"> · overlapped another session</span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {turn.overlapped === true
          ? 'See what this turn changed. Another session was working at the same time, so the range holds its edits too — they shared one settle commit and cannot be told apart by git.'
          : "See what this session's last turn changed, and take any of it back"}
      </TooltipContent>
    </Tooltip>
  )
}
