/**
 * The agent service's `Window`: a session's terminal for a plugin's own view
 * (Radar's chat, say). A window of its own onto the session, as the Agents
 * view and the dock open theirs, and smaller than a tab, so its fit is not the
 * size new sessions start at.
 */
import { SessionView } from './agents/agents-view'

export function SessionWindow({ session }: { session: string }): React.JSX.Element {
  return <SessionView key={session} id={session} visible trackGeometry={false} />
}
