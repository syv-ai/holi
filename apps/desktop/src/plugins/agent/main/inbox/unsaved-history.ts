import type { UnsavedHistory } from '../host/pty-sessions'
import type { Inbox } from './inbox'

export async function reportUnsavedHistory(
  { sessions, error }: UnsavedHistory,
  inbox: Pick<Inbox, 'raise'>,
): Promise<void> {
  console.error('[agent] session history could not be saved:', error)
  if (sessions.length === 0) return
  const reason = error instanceof Error ? error.message : String(error)
  const one = sessions.length === 1
  await inbox
    .raise({
      title: one
        ? 'A session is missing from History'
        : `${sessions.length} sessions are missing from History`,
      line: `${sessions.map(({ name }) => name).join(', ')}: Holi could not save ${one ? 'it' : 'them'} when it closed. ${reason}`,
    })
    .catch((err: unknown) => console.error('[agent] unsaved history notice:', err))
}
