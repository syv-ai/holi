import { useCallback, useEffect, useRef, useState } from 'react'
import { activeRemoteAtom, openExternal } from '@/plugin-api'
import { useAtomValue } from 'jotai'
import { Button } from '@/components/ui/button'
import { protonCap } from './proton-cap'

type Binding = Awaited<ReturnType<typeof protonCap.bindings>>[number]

export function ProtonSettings(): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  return <Connection key={remote ?? 'none'} remote={remote} />
}

function Connection({ remote }: { remote: string | null }): React.JSX.Element {
  const [bindings, setBindings] = useState<Binding[]>([])
  const [signIn, setSignIn] = useState<{ id: string; qr?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<string | null>(null)

  const refresh = useCallback(async () => {
    if (!remote) {
      setBindings([])
      return
    }
    try {
      setBindings(await protonCap.bindings(remote, {}))
    } catch {
      setError('Could not load Proton connection status.')
    }
  }, [remote])

  useEffect(() => {
    void refresh()
    return () => {
      const attempt = active.current
      active.current = null
      if (attempt && remote) void protonCap.qrCancel(remote, { attempt }).catch(() => undefined)
    }
  }, [refresh, remote])

  const connect = async () => {
    if (!remote || active.current) return
    const id = crypto.randomUUID()
    active.current = id
    setSignIn({ id })
    setError(null)
    try {
      const started = await protonCap.qrBegin(remote, { attempt: id })
      if (active.current !== id) return
      setSignIn({ id, qr: started.qr })
      await protonCap.bind(remote, { attempt: id })
      if (active.current === id) await refresh()
    } catch (reason) {
      if (active.current === id)
        setError(reason instanceof Error ? reason.message : 'Could not connect Proton.')
    } finally {
      if (active.current === id) {
        active.current = null
        setSignIn(null)
      }
    }
  }

  const disconnect = async () => {
    if (!remote) return
    setBusy(true)
    setError(null)
    try {
      await protonCap.unlink(remote, { bindingIds: bindings.map(({ bindingId }) => bindingId) })
    } catch {
      setError('The Proton connection changed. Try disconnecting again.')
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const identities = new Set(bindings.map(({ account }) => account))
  const kinds = new Set(bindings.map(({ kind }) => kind))
  const identity =
    bindings.length === 3 && identities.size === 1 && kinds.size === 3 ? bindings[0] : undefined
  return (
    <div className="space-y-4">
      {identity ? (
        <p role="status">
          {identity.email} ·{' '}
          {identity.connected ? 'Linked for Mail, Calendar and Contacts' : 'Reconnect Proton'}
        </p>
      ) : bindings.length ? (
        <p role="status">Proton connection needs repair.</p>
      ) : null}
      {!signIn && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void connect()} disabled={busy}>
            {identity && !identity.connected
              ? 'Reconnect'
              : bindings.length
                ? 'Repair Proton connection'
                : 'Connect Proton'}
          </Button>
          {bindings.length ? (
            <Button variant="quiet" disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          ) : (
            <Button
              variant="text"
              onClick={() =>
                openExternal('https://github.com/roman-16/proton-cli/releases/tag/v5.11.0')
              }
            >
              Get proton-cli 5.11.0
            </Button>
          )}
        </div>
      )}
      {signIn && (
        <div className="space-y-2">
          <p role="status">
            {signIn.qr ? 'Scan with a signed-in Proton app.' : 'Preparing sign-in…'}
          </p>
          {signIn.qr && (
            <img
              alt="Proton sign-in QR code"
              width={256}
              height={256}
              src={'data:image/svg+xml,' + encodeURIComponent(signIn.qr)}
            />
          )}
          <Button
            variant="quiet"
            onClick={() => {
              active.current = null
              setSignIn(null)
              if (remote)
                void protonCap.qrCancel(remote, { attempt: signIn.id }).catch(() => undefined)
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
