import { useAtomValue } from 'jotai'
import { agentSessionRowsAtom, type AgentSessionRow } from '@/plugin-api'
import { useDisplayedNow } from './displayed'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import type { Card } from '../shared/meeting'

export function useRun(card: Card | undefined) {
  const sessions = useAtomValue(agentSessionRowsAtom)
  const sent = card?.status === 'building' && card.buildSessionId !== undefined
  return { sent, run: sent ? sessions.find((s) => s.id === card.buildSessionId) : undefined }
}

const JUST_SENT_MS = 60_000

export function RunState({
  row,
  sentAt,
}: {
  row: AgentSessionRow | undefined
  sentAt: number
}): React.JSX.Element {
  const now = useDisplayedNow(5000)
  if (row === undefined) {
    return now - sentAt < JUST_SENT_MS ? (
      <Badge variant="secondary">Sent</Badge>
    ) : (
      <Badge variant="success">Done</Badge>
    )
  }
  if (row.state === 'needs-you') return <Badge variant="warning">Needs you</Badge>
  if (row.state === 'working') {
    return (
      <Badge variant="info">
        <Spinner />
        Running
      </Badge>
    )
  }
  return <Badge variant="secondary">Sent</Badge>
}
