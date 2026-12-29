import { useEffect, useRef, useState } from 'react'
import { Cable, Link2Off, RefreshCw } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { SettingsList } from '@/composites/settings-ui'
import { activeRemoteAtom } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import type { Config, Overview, Failure } from '../shared/discovery'
import { standardsCap } from './standards-cap'

const failureText: Record<Failure, string> = {
  missing: 'service not found',
  credentials: 'check your username and app password',
  tls: 'check the server certificate',
  'unsafe-redirect': 'use the destination HTTPS URL as an override',
  'invalid-response': 'check the service URL and account',
  unreachable: 'check the network and try again',
}
const kinds = ['mail', 'calendar', 'contacts'] as const

export function StandardsSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  return remote ? <ConnectionForm key={remote} remote={remote} /> : <></>
}

function ConnectionForm({ remote }: { remote: string }) {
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
          Copy your app password, then confirm which servers can receive it.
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
          {kind}: {failureText[failure!]}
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
            <Tooltip>
              <TooltipTrigger asChild>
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
              </TooltipTrigger>
              <TooltipContent>Reconnect</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Unlink ${connection.label}`}
                  disabled={busy}
                  onClick={() => {
                    if (remote !== null)
                      void refresh(() =>
                        standardsCap.unlink(remote, { account: connection.account }),
                      )
                  }}
                >
                  <Link2Off />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Unlink from this vault</TooltipContent>
            </Tooltip>
          </ItemActions>
        </Item>
      ))}
    </SettingsList>
  )
}
