/** The watched connection is explicit; a vault default is never a substitute. */
import { useEffect, useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  capClient,
  openSettingsSectionAtom,
  type UiCapability,
} from '@/plugin-api'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

interface Account {
  sub: string
  email: string
  missingScopes: string[]
}
const google = capClient<{ 'google.status': UiCapability<void, { accounts: Account[] }> }>('google')
type Load = { status: 'loading' } | { status: 'error' } | { status: 'ready'; accounts: Account[] }
type Props = { value?: string; onChange: (account: string) => void }

export function AutomationAccount(props: Props): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  // Remount even on A -> B -> A. No previous vault's choices survive a transition.
  return remote === null ? (
    <span role="status">Open a vault to choose a Google account.</span>
  ) : (
    <VaultAccount key={`${remote}:${revision}`} remote={remote} {...props} />
  )
}

function VaultAccount({ remote, value, onChange }: Props & { remote: string }): React.JSX.Element {
  const openSettings = useSetAtom(openSettingsSectionAtom)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [request, setRequest] = useState(0)
  useEffect(() => {
    let live = true
    void google.status(remote).then(
      ({ accounts }) => {
        if (live) setLoad({ status: 'ready', accounts })
      },
      () => {
        if (live) setLoad({ status: 'error' })
      },
    )
    return () => {
      live = false
    }
  }, [remote, request])

  const saved =
    value === undefined ? null : <span className="type-caption">Saved account ({value})</span>
  if (load.status === 'loading')
    return (
      <span className="flex flex-wrap items-center gap-2">
        <Skeleton role="status" aria-label="Loading Google accounts" className="h-7 w-40" />
        {saved}
      </span>
    )
  if (load.status === 'error')
    return (
      <span role="alert" className="flex flex-wrap items-center gap-2">
        {saved} Could not load Google accounts.
        <Button
          variant="outline"
          size="xs"
          onClick={() => {
            setLoad({ status: 'loading' })
            setRequest((n) => n + 1)
          }}
        >
          Retry
        </Button>
      </span>
    )
  const selected = load.accounts.find((account) => account.sub === value)
  const unavailable = value !== undefined && selected === undefined
  const needsReconnect = selected !== undefined && selected.missingScopes.length > 0
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Select
        value={value ?? ''}
        onValueChange={(account) => {
          if (
            load.accounts.some((entry) => entry.sub === account && entry.missingScopes.length === 0)
          )
            onChange(account)
        }}
      >
        <SelectTrigger
          size="sm"
          aria-label="Watched Google account"
          aria-invalid={unavailable || needsReconnect}
        >
          <SelectValue placeholder="Choose account" />
        </SelectTrigger>
        <SelectContent>
          {unavailable && (
            <SelectItem value={value} disabled>
              Unavailable account ({value})
            </SelectItem>
          )}
          {load.accounts.map((account) => (
            <SelectItem
              key={account.sub}
              value={account.sub}
              disabled={account.missingScopes.length > 0}
            >
              {account.email}
              {account.missingScopes.length > 0 ? ' (reconnect needed)' : ''}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {unavailable && (
        <span role="status" className="type-caption">
          This saved connection is unavailable; choose a connection to watch.
        </span>
      )}
      {needsReconnect && (
        <span role="status" className="type-caption">
          Reconnect this account in Connections.
        </span>
      )}
      {load.accounts.length === 0 && <span role="status">No Google accounts connected.</span>}
      {(load.accounts.length === 0 || unavailable || needsReconnect) && (
        <Button variant="outline" size="xs" onClick={() => openSettings('connections')}>
          Open Connections
        </Button>
      )}
    </span>
  )
}
