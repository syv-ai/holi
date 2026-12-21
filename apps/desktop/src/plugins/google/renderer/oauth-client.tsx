import { useAtomValue } from 'jotai'
import { ExternalLinkIcon, KeyRoundIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { activeRemoteAtom, openExternal } from '@/plugin-api'
import { googleCap } from './google-cap'

type ClientInfo = Awaited<ReturnType<typeof googleCap.client>>

const CREDENTIALS_URL = 'https://console.cloud.google.com/apis/credentials'

function clientLabel(client: ClientInfo): string {
  if (client.source === 'own') return `Your own client, ${client.id}.`
  if (client.source === 'environment') return 'The client in HOLI_GOOGLE_CLIENT_ID.'
  return 'Holi’s client, which accepts syv.ai accounts only. Any other account needs your own client.'
}

interface OAuthClientRead {
  client: ClientInfo | null
  failed: boolean
  reload: () => void
}

export function useOAuthClient(visible: boolean): OAuthClientRead {
  const remote = useAtomValue(activeRemoteAtom)
  const [read, setRead] = useState<{ remote: string; client: ClientInfo | null } | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (remote === null || !visible) return
    let live = true
    setRead((held) => (held?.client === null ? null : held))
    googleCap.client(remote).then(
      (client) => live && setRead({ remote, client }),
      () => live && setRead({ remote, client: null }),
    )
    return () => {
      live = false
    }
  }, [remote, version, visible])

  const current = read !== null && read.remote === remote ? read : null
  return {
    client: current?.client ?? null,
    failed: current !== null && current.client === null,
    reload: () => setVersion((v) => v + 1),
  }
}

export function OAuthClient({
  client,
  failed,
  reload,
  beforeChange,
  disabled = false,
  visible = true,
}: OAuthClientRead & {
  beforeChange: (change: () => Promise<void>) => Promise<string | null>
  disabled?: boolean
  visible?: boolean
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const [open, setOpen] = useState(false)
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!visible) {
      setOpen(false)
    }
  }, [visible])

  const close = () => {
    setOpen(false)
    setId('')
    setSecret('')
    setError(null)
  }

  const save = async (next: { id: string; secret: string }) => {
    if (remote === null) return
    setBusy(true)
    try {
      const error = await beforeChange(async () => {
        await googleCap.setClient(remote, next)
      })
      if (error !== null) {
        setError(error)
        return
      }
      close()
      reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the client.')
    } finally {
      setBusy(false)
    }
  }

  const canSave = !busy && id.trim() !== '' && secret.trim() !== ''

  return (
    <Item variant="muted" data-oauth-client>
      <ItemMedia variant="icon">
        <KeyRoundIcon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>OAuth client for new connections</ItemTitle>
        <ItemDescription className="break-words">
          {client !== null ? (
            clientLabel(client)
          ) : failed ? (
            'Could not read the client for new connections.'
          ) : (
            <Skeleton className="h-4 w-48" />
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {failed ? (
          <Button variant="outline" size="sm" onClick={reload}>
            Retry
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={client === null || disabled}
            onClick={() => setOpen(true)}
          >
            {client?.source === 'own' ? 'Change client…' : 'Use your own client…'}
          </Button>
        )}
      </ItemActions>

      <Dialog open={visible && open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent
          size="md"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
              event.preventDefault()
              if (canSave) void save({ id, secret })
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Your own OAuth client</DialogTitle>
            <DialogDescription>
              For a Google account outside syv.ai, create an OAuth client of type Desktop app.
              Enable the Gmail, Google Calendar, Google Drive and People APIs in Google Cloud. On
              the OAuth consent screen, add the full Drive scope{' '}
              <code className="wrap-anywhere">https://www.googleapis.com/auth/drive</code>. The{' '}
              <code>drive.file</code> scope can’t list and share arbitrary existing files in Drive.
              Used for future connections in this vault only; existing accounts stay connected with
              their original client.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="self-start"
              onClick={() => openExternal(CREDENTIALS_URL)}
            >
              <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
              Make one in Google Cloud
            </Button>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="google-client-id">Client ID</FieldLabel>
                <Input
                  id="google-client-id"
                  value={id}
                  placeholder="123-abc.apps.googleusercontent.com"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setId(event.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="google-client-secret">Client secret</FieldLabel>
                <Input
                  id="google-client-secret"
                  type="password"
                  value={secret}
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setSecret(event.target.value)}
                />
              </Field>
              {error !== null ? <FieldError>{error}</FieldError> : null}
            </FieldGroup>
          </DialogBody>
          <DialogFooter
            start={
              client?.source === 'own' ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void save({ id: '', secret: '' })}
                >
                  Use the default client
                </Button>
              ) : undefined
            }
          >
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="button" disabled={!canSave} onClick={() => void save({ id, secret })}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Item>
  )
}
