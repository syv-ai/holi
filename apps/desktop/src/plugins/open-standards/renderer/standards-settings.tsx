import { useEffect, useRef, useState } from 'react'
import { Cable, Link2Off, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { SettingsList } from '@/composites/settings-ui'
import { activeRemoteAtom } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import type { Config, Overview } from '../shared/discovery'
import { standardsCap } from './standards-cap'
const kinds = ['mail', 'calendar', 'contacts'] as const

export function StandardsSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const [server, setServer] = useState('')
  const [username, setUsername] = useState('')
  const [endpoints, setEndpoints] = useState<Record<string, string>>({})
  const [overview, setOverview] = useState<Overview>({ connections: [], failures: {} })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)

  const refresh = async (action: () => Promise<Overview>) => {
    const request = ++generation.current
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (request === generation.current) setOverview(next)
    } catch (reason) {
      if (request === generation.current)
        setError(reason instanceof Error ? reason.message : 'Could not update services.')
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  useEffect(() => {
    if (remote !== null) void refresh(() => standardsCap.list(remote))
  }, [remote])

  const connect = () => {
    if (remote === null) return
    const configured = Object.fromEntries(
      kinds.flatMap((kind) => {
        const endpoint = endpoints[kind]?.trim()
        return endpoint ? [[kind, endpoint]] : []
      }),
    ) as Config['endpoints']
    void refresh(() =>
      standardsCap.connect(remote, {
        server: server.trim() || undefined,
        username: username.trim(),
        endpoints: configured,
      }),
    )
  }

  return (
    <SettingsList>
      <div className="space-y-3">
        <p className="type-body text-muted-foreground">
          Copy your app password to the clipboard. Holi asks before sending it to the listed service
          origins.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="standards-server">Server URL (optional)</Label>
            <Input
              id="standards-server"
              value={server}
              onChange={(event) => setServer(event.target.value)}
              placeholder="https://mail.example.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="standards-username">Username</Label>
            <Input
              id="standards-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
            />
          </div>
          {kinds.map((kind) => (
            <div className="space-y-1.5" key={kind}>
              <Label htmlFor={`standards-${kind}`}>
                {kind.charAt(0).toUpperCase() + kind.slice(1)} endpoint override (optional)
              </Label>
              <Input
                id={`standards-${kind}`}
                value={endpoints[kind] ?? ''}
                onChange={(event) =>
                  setEndpoints((current) => ({ ...current, [kind]: event.target.value }))
                }
                placeholder="https://service.example.com/"
              />
            </div>
          ))}
        </div>
        <Button
          onClick={connect}
          disabled={
            busy ||
            remote === null ||
            !username.trim() ||
            (!server.trim() && !kinds.some((kind) => endpoints[kind]?.trim()))
          }
        >
          <Cable /> Discover and connect
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {Object.entries(overview.failures).map(([kind, failure]) => (
        <p role="status" className="type-body text-muted-foreground" key={kind}>
          {kind}: {failure === 'missing' ? 'service not found' : `could not connect (${failure})`}
        </p>
      ))}
      {overview.connections.map((connection) => (
        <Item key={connection.account}>
          <ItemContent>
            <ItemTitle>{connection.label || connection.kind}</ItemTitle>
            <ItemDescription>
              {connection.kind} · {connection.origin}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Reconnect ${connection.label}`}
              disabled={busy}
              onClick={() => {
                if (remote !== null)
                  void refresh(() =>
                    standardsCap.reconnect(remote, { account: connection.account }),
                  )
              }}
            >
              <RefreshCw />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Unlink ${connection.label}`}
              disabled={busy}
              onClick={() => {
                if (remote !== null)
                  void refresh(() => standardsCap.unlink(remote, { account: connection.account }))
              }}
            >
              <Link2Off />
            </Button>
          </ItemActions>
        </Item>
      ))}
    </SettingsList>
  )
}
