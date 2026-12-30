import { useEffect, useRef, useState } from 'react'
import { Cable, Link2Off, RefreshCw, Trash2 } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { SettingsList } from '@/composites/settings-ui'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import { activeRemoteAtom } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import type { AccountImpact, Config, Overview, Failure } from '../shared/discovery'
import { standardsCap } from './standards-cap'

const failureText: Record<Failure, string> = {
  unsupported: 'this service is not supported',
  revoked: 'reconnect with a valid app password',
  'permission-denied': 'check access to this service',
  throttled: 'wait before trying again',
  missing: 'service not found',
  credentials: 'check your username and app password',
  tls: 'check the server certificate',
  'unsafe-redirect': 'use the destination HTTPS URL as an override',
  'invalid-response': 'check the service URL and account',
  unreachable: 'check the network and try again',
}
const services = [
  { kind: 'mail', label: 'Mail (JMAP)', path: '/.well-known/jmap' },
  { kind: 'calendar', label: 'Calendar (CalDAV)', path: '/.well-known/caldav' },
  { kind: 'contacts', label: 'Contacts (CardDAV)', path: '/.well-known/carddav' },
] as const

type PendingAction = { impact: AccountImpact; action: 'unlink' | 'remove' }

export function StandardsSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  return remote ? <ConnectionForm key={remote} remote={remote} /> : <></>
}

function ConnectionForm({ remote }: { remote: string }) {
  const [server, setServer] = useState('')
  const [username, setUsername] = useState('')
  const [endpoints, setEndpoints] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<string[]>([])
  const [overview, setOverview] = useState<Overview>({ connections: [], failures: {} })
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const generation = useRef(0)

  const refresh = async (action: () => Promise<Overview>): Promise<boolean> => {
    const request = ++generation.current
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (request === generation.current) setOverview(next)
      return true
    } catch (reason) {
      if (request === generation.current)
        setError(reason instanceof Error ? reason.message : 'Could not update services.')
      return false
    } finally {
      if (request === generation.current) setBusy(false)
    }
  }

  useEffect(() => {
    void refresh(() => standardsCap.list(remote))
  }, [remote])

  const serverUrl = (() => {
    if (!server.trim()) return undefined
    try {
      const url = new URL(server.trim())
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash ? url : null
    } catch {
      return null
    }
  })()

  const configuredEndpoints = () =>
    Object.fromEntries(
      services.flatMap(({ kind, path }) => {
        if (!selected.includes(kind)) return []
        const endpoint = endpoints[kind]?.trim()
        if (endpoint) return [[kind, endpoint]]
        return serverUrl instanceof URL ? [[kind, new URL(path, serverUrl).href]] : []
      }),
    ) as Config['endpoints']

  const connect = () => {
    void refresh(() =>
      standardsCap.connect(remote, {
        server: undefined,
        username: username.trim(),
        endpoints: configuredEndpoints(),
      }),
    )
  }

  const preview = async (account: string, action: PendingAction['action']) => {
    setBusy(true)
    setError(null)
    try {
      setPendingAction({ impact: await standardsCap.preview(remote, { account }), action })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not inspect account bindings.')
    } finally {
      setBusy(false)
    }
  }

  const confirmAction = async () => {
    if (!pendingAction) return
    const { impact, action } = pendingAction
    const expectedBindingIds = impact.bindings.map((binding) => binding.bindingId)
    await refresh(() =>
      action === 'unlink'
        ? standardsCap.unlink(remote, {
            account: impact.account,
            bindingId:
              impact.bindings.find((binding) => binding.remote === remote)?.bindingId ?? '',
          })
        : standardsCap.remove(remote, { account: impact.account, expectedBindingIds }),
    )
  }

  const accountLabel = (item: Overview['connections'][number] | AccountImpact) => {
    const duplicate = overview.connections.some(
      (other) =>
        other.account !== item.account &&
        other.label === item.label &&
        other.kind === item.kind &&
        other.username === item.username &&
        other.origin === item.origin,
    )
    return (item.label || item.kind) + (duplicate ? ' · ' + item.account.slice(0, 10) : '')
  }
  const actionDescription = pendingAction
    ? `${pendingAction.impact.kind} · ${accountLabel(pendingAction.impact)} (${pendingAction.impact.username}) · ${pendingAction.impact.origin}. ${pendingAction.action === 'unlink' ? 'This removes the account connection from this vault only. ' : 'This removes the account connection from every vault. '}Affected vaults: ${
        pendingAction.impact.bindings
          .filter((binding) => pendingAction.action === 'remove' || binding.remote === remote)
          .map((binding) => binding.remote)
          .join(', ') || 'none'
      }.`
    : undefined

  return (
    <>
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
            <fieldset className="col-span-full space-y-2">
              <legend className="type-label">Services to connect</legend>
              <div className="flex flex-wrap gap-3">
                {services.map(({ kind, label }) => (
                  <label key={kind} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={selected.includes(kind)}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked === true
                            ? [...current, kind]
                            : current.filter((value) => value !== kind),
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            {services
              .filter(({ kind }) => selected.includes(kind))
              .map(({ kind }) => (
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
          {serverUrl === null && (
            <p role="alert" className="text-sm text-destructive">
              Enter an HTTPS server URL without credentials.
            </p>
          )}
          <Button
            onClick={connect}
            disabled={
              busy ||
              !username.trim() ||
              selected.length === 0 ||
              serverUrl === null ||
              selected.some((kind) => !serverUrl && !endpoints[kind]?.trim())
            }
          >
            <Cable /> {busy ? 'Working…' : 'Discover and connect'}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}{' '}
            <Button
              size="sm"
              variant="text"
              onClick={() => void refresh(() => standardsCap.list(remote))}
            >
              Reload accounts
            </Button>
          </p>
        )}
        {Object.entries(overview.failures).map(([kind, failure]) => (
          <p role="status" className="type-body text-muted-foreground" key={kind}>
            {kind}: {failureText[failure!]}
          </p>
        ))}
        {overview.connections.map((connection) => (
          <Item key={`${connection.account}:${connection.kind}:${connection.origin}`}>
            <ItemContent>
              <ItemTitle>
                {accountLabel(connection)} · {connection.username}
              </ItemTitle>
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
                    aria-label={`Reconnect ${accountLabel(connection)} (${connection.username}) at ${connection.origin}`}
                    disabled={busy}
                    onClick={() =>
                      void refresh(() =>
                        standardsCap.reconnect(remote, { account: connection.account }),
                      )
                    }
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
                    aria-label={`Unlink ${accountLabel(connection)} (${connection.username}) from this vault`}
                    disabled={busy}
                    onClick={() => void preview(connection.account, 'unlink')}
                  >
                    <Link2Off />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Unlink from this vault</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost-destructive"
                    size="icon-sm"
                    aria-label={`Remove ${accountLabel(connection)} (${connection.username}) account`}
                    disabled={busy}
                    onClick={() => void preview(connection.account, 'remove')}
                  >
                    <Trash2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Remove account from all vaults</TooltipContent>
              </Tooltip>
            </ItemActions>
          </Item>
        ))}
      </SettingsList>
      <ConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null)
        }}
        title={
          pendingAction?.action === 'remove'
            ? 'Remove account everywhere?'
            : 'Unlink from this vault?'
        }
        description={actionDescription}
        confirmLabel={pendingAction?.action === 'remove' ? 'Remove account' : 'Unlink'}
        destructive
        onConfirm={confirmAction}
      />
    </>
  )
}
