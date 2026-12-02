/**
 * Radar's conversations in Settings (docs/features/radar.md, Conversations):
 * whether the Stop hook is in the person's own Claude Code settings, and the
 * button that puts it in or takes it out. Main edits the file; the window
 * knows only the state.
 */
import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { SettingsList, SettingsNote, SettingsRow } from '@/composites/settings-ui'
import type { HookState } from '../main/heard-hook'
import { radarCap } from './radar-cap'
import { message } from './state'

const BADGE: Readonly<
  Record<HookState, { text: string; variant: 'success' | 'warning' | 'secondary' }>
> = {
  on: { text: 'On', variant: 'success' },
  elsewhere: { text: 'Another Holi', variant: 'warning' },
  off: { text: 'Off', variant: 'secondary' },
}

export function ConversationsSection({ remote }: { remote: string }): React.JSX.Element {
  const active = useAtomValue(activeRemoteAtom)
  const [state, setState] = useState<HookState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = active === remote

  useEffect(() => {
    if (!live) return
    void radarCap.hook(remote).then(
      (s) => setState(s.state),
      (e: unknown) => setError(message(e)),
    )
  }, [live, remote])

  const set = async (on: boolean) => {
    setBusy(true)
    setError(null)
    try {
      setState((await radarCap.setHook(remote, { on })).state)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsList>
      <SettingsRow
        label="Hear conversations at once"
        meta={
          state === null ? null : <Badge variant={BADGE[state].variant}>{BADGE[state].text}</Badge>
        }
        description="Radar reads where your work stands from your Claude Code conversations, in a terminal, the desktop app or Dash: what is left, and whose turn it is. A hook in your own Claude Code settings tells it the moment a turn ends, so a card changes about a minute and a half after a conversation goes quiet. Without it, Radar finds the change within five minutes."
      >
        {live ? (
          <div className="flex items-center gap-2">
            {state !== 'on' && (
              <Button size="sm" disabled={busy} onClick={() => void set(true)}>
                {busy && <Spinner />}
                {state === 'elsewhere' ? 'Point it at this Holi' : 'Install the hook'}
              </Button>
            )}
            {state !== null && state !== 'off' && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void set(false)}>
                Remove
              </Button>
            )}
          </div>
        ) : (
          <SettingsNote>Open this vault to set up the hook.</SettingsNote>
        )}
        {error !== null && <FieldError>{error}</FieldError>}
        <SettingsNote>
          It adds one Stop hook to ~/.claude/settings.json and changes nothing else there. The hook
          only copies what Claude Code hands it (which session ended a turn, and where its
          transcript is) into a folder of Holi’s, kept a day; it prints nothing, sends nothing over
          the network and never holds up a turn. A background Claude Code run with the triage model
          reads the conversation, without its tools’ output.
        </SettingsNote>
      </SettingsRow>
    </SettingsList>
  )
}
