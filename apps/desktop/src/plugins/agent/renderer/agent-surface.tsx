import { useAtomValue, useSetAtom } from 'jotai'
import { agentGeometryAtom, agentSessionsAtom, agentTerminalsAtom } from './state/sessions'
import { SessionTerminal } from './session-terminal'
import { TurnChip } from './turn-chip'

function AgentTurnChip({ terminalId }: { terminalId: string }): React.JSX.Element | null {
  const terminals = useAtomValue(agentTerminalsAtom)
  const sessionId = terminals.find((t) => t.id === terminalId)?.launchedFor ?? null
  if (sessionId === null) return null
  return (
    <div className="shrink-0 border-t border-divider px-4 py-1">
      {}
      <TurnChip key={sessionId} sessionId={sessionId} />
    </div>
  )
}

export function AgentSurface({
  id,
  visible,
}: {
  id?: string
  visible: boolean
}): React.JSX.Element | null {
  const setGeometry = useSetAtom(agentGeometryAtom)
  const terminals = useAtomValue(agentTerminalsAtom)
  const sessions = useAtomValue(agentSessionsAtom)
  if (id === undefined) return null
  return (
    <>
      <SessionTerminal
        terminalId={id}
        sessionId={terminals.find((terminal) => terminal.id === id)?.launchedFor ?? undefined}
        provider={
          sessions.find(
            (session) =>
              session.id === terminals.find((terminal) => terminal.id === id)?.launchedFor,
          )?.provider as 'pi' | 'claude' | 'codex' | undefined
        }
        visible={visible}
        onGeometry={(cols, rows) => setGeometry({ cols, rows })}
      />
      <AgentTurnChip terminalId={id} />
    </>
  )
}
