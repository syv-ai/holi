/**
 * Radar's Discord bot in Settings: the bot's token, which goes to main and
 * never comes back (the window knows only whether one is set), and how to
 * make the bot. The rest of Radar's settings (your user id, the channels,
 * mail, the triage model) are its declared settings, drawn by the Plugins
 * page.
 */
import { useAtomValue } from 'jotai'
import { useEffect, useId, useState } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { SettingsList, SettingsNote, SettingsRow } from '@/composites/settings-ui'
import { radarCap } from './radar-cap'
import { message } from './state'

export function DiscordSection({ remote }: { remote: string }): React.JSX.Element {
  const active = useAtomValue(activeRemoteAtom)
  const id = useId()
  const [has, setHas] = useState<boolean | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = active === remote

  useEffect(() => {
    if (!live) return
    void radarCap.discordStatus(remote).then(
      (s) => setHas(s.hasToken),
      () => setHas(null),
    )
  }, [live, remote])

  const save = async (value: string | null) => {
    setBusy(true)
    setError(null)
    try {
      setHas((await radarCap.setDiscordToken(remote, { token: value })).hasToken)
      setToken('')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsList>
      <SettingsRow
        label="Discord bot"
        meta={
          has === true ? (
            <Badge variant="success">Set</Badge>
          ) : has === false ? (
            <Badge variant="secondary">Not set</Badge>
          ) : null
        }
        description="Discord lets no program read your own messages, so Radar reads through a bot you add to your server: mentions of you, and anything sent or forwarded to the bot."
      >
        {live ? (
          <Field data-invalid={error !== null || undefined}>
            <FieldLabel htmlFor={id}>Bot token</FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id={id}
                type="password"
                value={token}
                spellCheck={false}
                autoComplete="off"
                placeholder={has === true ? 'Replace the token' : 'Paste the bot’s token'}
                aria-invalid={error !== null || undefined}
                onChange={(e) => setToken(e.target.value)}
              />
              <Button
                size="sm"
                disabled={busy || token.trim() === ''}
                onClick={() => void save(token)}
              >
                {busy && <Spinner />}
                Save
              </Button>
              {has === true && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>
                  Remove
                </Button>
              )}
            </div>
            <FieldDescription>
              Stored encrypted on this Mac, never in the vault or git.
            </FieldDescription>
            {error !== null && <FieldError>{error}</FieldError>}
          </Field>
        ) : (
          <SettingsNote>Open this vault to set the bot’s token.</SettingsNote>
        )}
        <SettingsNote>
          Make the bot at discord.com/developers: New Application, then Bot. Turn on Message Content
          Intent, copy the token here, and invite it to the server with the Read Message History
          permission. Then set your own Discord user id under Plugins, Radar. A direct message
          between two people never reaches a bot: forward it to the bot instead.
        </SettingsNote>
      </SettingsRow>
    </SettingsList>
  )
}
