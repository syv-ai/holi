import { useEffect, useRef, useState } from 'react'
import { Cable, Link2Off } from 'lucide-react'
import { activeRemoteAtom } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { protonCap } from './proton-cap'

const services = [
  { kind: 'mail', label: 'Mail' },
  { kind: 'calendar', label: 'Calendar' },
  { kind: 'contacts', label: 'Contacts' },
] as const

type Kind = (typeof services)[number]['kind']
type Binding = { kind: Kind; account: string; bindingId: string; profile: string; email: string }

export function ProtonSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const [profile, setProfile] = useState('')
  const [selected, setSelected] = useState<Kind[]>(['mail'])
  const [bindings, setBindings] = useState<Binding[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const activeRemote = useRef<string | null>(remote)

  const refresh = async (target: string) => {
    try {
      const next = await protonCap.bindings(target, {})
      if (activeRemote.current === target) setBindings(next)
    } catch (reason) {
      if (activeRemote.current === target)
        setError(reason instanceof Error ? reason.message : 'Could not load Proton bindings.')
    }
  }

  useEffect(() => {
    activeRemote.current = remote
    setProfile('')
    setBindings([])
    setError(null)
    if (remote) void refresh(remote)
  }, [remote])

  const bind = async () => {
    if (!remote) return
    setBusy(true)
    setError(null)
    try {
      await protonCap.bind(remote, { profile: profile.trim(), services: selected })
      if (activeRemote.current === remote) await refresh(remote)
    } catch (reason) {
      if (activeRemote.current === remote)
        setError(
          reason instanceof Error ? reason.message : 'Could not connect this Proton profile.',
        )
    } finally {
      setBusy(false)
    }
  }

  const unlink = async (binding: Binding) => {
    if (!remote) return
    setBusy(true)
    setError(null)
    try {
      await protonCap.unlink(remote, {
        kind: binding.kind,
        account: binding.account,
        bindingId: binding.bindingId,
      })
      if (activeRemote.current === remote) await refresh(remote)
    } catch (reason) {
      if (activeRemote.current === remote)
        setError(reason instanceof Error ? reason.message : 'Could not disconnect this binding.')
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
            https://github.com/roman-16/proton-cli/releases/tag/v5.11.0. Sign in to a dedicated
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
          In your terminal, run <code>proton-cli --profile work account login</code>. Ctrl+C
          cancels.
        </p>
      </div>
      <fieldset className="space-y-2" disabled={busy}>
        <legend className="type-label">Bind services in this vault</legend>
        {services.map(({ kind, label }) => (
          <div key={kind} className="flex items-center gap-2">
            <Checkbox
              id={`proton-service-${kind}`}
              checked={selected.includes(kind)}
              onCheckedChange={(checked) =>
                setSelected((current) =>
                  checked
                    ? [...new Set([...current, kind])]
                    : current.filter((value) => value !== kind),
                )
              }
            />
            <Label htmlFor={`proton-service-${kind}`}>{label}</Label>
          </div>
        ))}
      </fieldset>
      <Button
        onClick={bind}
        disabled={busy || profile.trim().length === 0 || selected.length === 0}
      >
        <Cable /> Connect profile
      </Button>
      {bindings.map((binding) => (
        <div
          key={`${binding.kind}:${binding.account}`}
          className="flex items-center justify-between gap-2"
        >
          <p role="status">
            {services.find(({ kind }) => kind === binding.kind)?.label}: {binding.email} (profile{' '}
            {binding.profile})
          </p>
          <Button variant="quiet" disabled={busy} onClick={() => void unlink(binding)}>
            <Link2Off /> Disconnect
          </Button>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <p className="type-body text-muted-foreground">
        Disconnect removes only this vault’s selected service binding. It does not sign out or
        change the Proton profile.
      </p>
    </div>
  )
}
