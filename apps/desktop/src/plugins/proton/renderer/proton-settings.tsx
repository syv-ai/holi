import { useState } from 'react'
import { Cable, Link2Off } from 'lucide-react'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { activeRemoteAtom } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import { usePluginSetting } from '@/plugin-api'
import { PROTON_INFO } from '../info'
import type { ProtonAccount } from '../shared/cli'
import { protonCap } from './proton-cap'

export function ProtonSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const saved = usePluginSetting(PROTON_INFO, 'profile')
  const [profile, setProfile] = useState(
    Array.isArray(saved) && typeof saved[0] === 'string' ? saved[0] : '',
  )
  const [account, setAccount] = useState<ProtonAccount | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const bind = async () => {
    if (!remote) return
    setBusy(true)
    setError(null)
    try {
      const next = await protonCap.bind(remote, { profile: profile.trim() })
      setAccount(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not connect this Proton profile.')
    } finally {
      setBusy(false)
    }
  }
  const unlink = async () => {
    if (!remote) return
    setBusy(true)
    setError(null)
    try {
      await protonCap.unlink(remote, { profile: profile.trim() })
      setAccount(null)
      setProfile('')
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not disconnect this Proton profile.',
      )
    } finally {
      setBusy(false)
    }
  }

  if (!remote) return <></>
  return (
    <div className="space-y-4">
      <Item>
        <ItemContent>
          <ItemTitle>Connect a Proton CLI profile</ItemTitle>
          <ItemDescription>
            Install proton-cli 5.11.0 from the tagged release at
            https://github.com/roman-16/proton-cli/releases/tag/v5.11.0, then sign in to a dedicated
            profile in your own terminal. Holi never starts login or opens a browser.
          </ItemDescription>
        </ItemContent>
      </Item>
      <div className="space-y-2">
        <Label htmlFor="proton-profile">Profile name</Label>
        <Input
          id="proton-profile"
          autoComplete="off"
          value={profile}
          onChange={(event) => setProfile(event.target.value)}
          placeholder="work"
          disabled={busy}
        />
        <p className="type-body text-muted-foreground">
          To sign in outside Holi: run{' '}
          <code>proton --profile {profile || 'work'} account login</code> in a terminal; Ctrl+C
          cancels.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={bind} disabled={busy || profile.trim().length === 0}>
          <Cable /> Connect profile
        </Button>
        {Array.isArray(saved) && saved[0] === profile && (
          <Button variant="quiet" onClick={unlink} disabled={busy}>
            <Link2Off /> Disconnect
          </Button>
        )}
      </div>
      {account && (
        <p role="status">
          Connected to {account.email} (profile {account.profile}).
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <p className="type-body text-muted-foreground">
        Disconnect removes this local Holi binding only. It does not sign out or change the Proton
        profile.
      </p>
    </div>
  )
}
