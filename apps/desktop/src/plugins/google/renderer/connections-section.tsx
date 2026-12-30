import { useAtomValue } from 'jotai'
import { ImageIcon, ShieldCheckIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Frame, FramePanel } from '@/components/ui/frame'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { IconTile } from '@/components/ui/icon-tile'
import { pluginMark } from '@/composites/marks'
import {
  activeRemoteAtom,
  activeVaultSettingsAtom,
  loadVaultSettingsAtom,
  withSavedBuffers,
} from '@/plugin-api'
import { useSetAtom } from 'jotai'
import { googleCap } from './google-cap'
import { messageOf } from './google-errors'
import { useGoogleAccount } from './account'
import { OAuthClient, useOAuthClient } from './oauth-client'
import {
  useAlwaysAllowedSenders,
  useForgetImageSenders,
  useMailImagePolicyPending,
  useSetAllSenderImages,
} from './mail-images'
import { Switch } from '@/components/ui/switch'
import { MailMarkersSettings } from './mail-markers-settings'
import { MailLabelsSettings } from './mail-labels-settings'
import { MailNotificationsSetting } from './mail-notifications-setting'
import { ConfirmDialog } from '@/composites/confirm-dialog'

type Outcome = 'denied' | 'timeout' | 'cancelled'
type Phase = { kind: 'idle'; outcome?: Outcome; error?: string } | { kind: 'connecting' }

const OUTCOME: Record<Outcome, string> = {
  denied: 'You cancelled the Google consent.',
  timeout: 'The connection timed out. Try again.',
  cancelled: '',
}

const BLOCKED_HINT = 'If Google blocked the account, change the OAuth client.'

export function ConnectionsSection({ visible = true }: { visible?: boolean }): React.JSX.Element {
  const {
    account,
    loading,
    readError,
    missingScopes,
    needsReconnect,
    currentSub,
    defaultSub,
    accounts: linked,
    selectAccount,
    refresh: refreshGoogle,
    refreshAndWait,
  } = useGoogleAccount('default')
  const accounts = linked.map((entry) =>
    entry.clientId ? { ...entry, email: entry.email + ' · ' + entry.clientId } : entry,
  )
  const remote = useAtomValue(activeRemoteAtom)
  const oauthClient = useOAuthClient(visible)
  const syvOnly = oauthClient.client?.source === 'shipped'
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [lifecycleError, setLifecycleError] = useState<string | null>(null)
  const [changingAccount, setChangingAccount] = useState(false)
  const [pendingAction, setPendingAction] = useState<{
    kind: 'disconnect' | 'remove' | 'forget'
    sub: string
    email: string
    remote: string
  } | null>(null)
  const connecting = useRef<string | null>(null)
  const generation = useRef(0)
  const invalidateGeneration = () => {
    generation.current++
  }
  useEffect(() => {
    if (!visible) {
      invalidateGeneration()
      const remote = connecting.current
      connecting.current = null
      if (remote !== null) void googleCap.cancelConnect(remote)
      setPhase({ kind: 'idle' })
    }
    setPhase({ kind: 'idle' })
    setChangingAccount(false)
    setLifecycleError(null)
    setPendingAction(null)
    return () => {
      invalidateGeneration()
      const remote = connecting.current
      connecting.current = null
      if (remote !== null) void googleCap.cancelConnect(remote)
    }
  }, [visible, remote, currentSub])

  const connect = async () => {
    if (remote === null) return
    const attempt = ++generation.current
    const ownsAttempt = () => generation.current === attempt
    setPhase({ kind: 'connecting' })
    connecting.current = remote
    try {
      await withSavedBuffers(async () => {
        if (ownsAttempt()) await googleCap.connect(remote)
      })
      if (!ownsAttempt()) return
      const result = await googleCap.awaitConnect(remote)
      if (!ownsAttempt()) return
      if (result.kind === 'granted') {
        refreshGoogle()
        setPhase({ kind: 'idle' })
      } else {
        setPhase({ kind: 'idle', outcome: result.kind })
      }
    } catch (err) {
      if (!ownsAttempt()) return
      setPhase({
        kind: 'idle',
        error: err instanceof Error ? err.message : 'Could not connect to Google.',
      })
    } finally {
      if (ownsAttempt()) connecting.current = null
    }
  }

  const changeAccount = async (
    change: () => Promise<unknown>,
    showLifecycleError = true,
  ): Promise<string | null> => {
    const owner = generation.current
    const ownsChange = () => generation.current === owner
    setChangingAccount(true)
    setLifecycleError(null)
    let mutationStarted = false
    try {
      await withSavedBuffers(async () => {
        if (!ownsChange()) return
        mutationStarted = true
        await change()
        if (ownsChange()) await refreshAndWait()
      })
      return ownsChange() ? null : 'The account change belongs to an earlier view.'
    } catch (err) {
      const detail = err instanceof Error ? ` ${err.message}` : ''
      const message = mutationStarted
        ? `Could not confirm the Google account change.${detail} Check the connection before retrying.`
        : `Could not save your mail draft, so the Google account was not changed.${detail} The current account remains connected. Save or copy the draft, then retry.`
      if (showLifecycleError && ownsChange()) setLifecycleError(message)
      return message
    } finally {
      if (ownsChange()) setChangingAccount(false)
    }
  }

  const confirmPendingAction = async () => {
    const action = pendingAction
    if (action === null || action.remote !== remote) return
    await changeAccount(() =>
      action.kind === 'forget'
        ? googleCap.forgetExpired(action.remote)
        : action.kind === 'disconnect'
          ? googleCap.disconnectVault(action.remote, { sub: action.sub })
          : googleCap.removeAccount(action.remote, { sub: action.sub }),
    )
  }

  const chooseAccount = async (sub: string) => {
    if (remote === null) return
    const result = await changeAccount(() => googleCap.useAccount(remote, { sub }))
    if (result === null) selectAccount(sub)
  }

  const connected = account != null
  const changing = loading || readError || changingAccount
  const busy = phase.kind === 'connecting' || changing
  const waited =
    phase.kind === 'connecting' || (phase.kind === 'idle' && phase.outcome === 'timeout')
  const failure =
    phase.kind === 'idle' ? (phase.error ?? (phase.outcome && OUTCOME[phase.outcome])) : undefined
  const needsReconsent = connected && missingScopes.length > 0
  const scopeGaps = new Set(missingScopes.map((scope) => scope.split('/').at(-1)))
  const affectedFeatures = [
    scopeGaps.has('gmail.modify') && 'Gmail actions such as marking read, starring and archiving',
    (scopeGaps.has('contacts.readonly') || scopeGaps.has('contacts.other.readonly')) &&
      'Google contact suggestions',
    scopeGaps.has('calendar.readonly') && 'viewing Google Calendar',
    scopeGaps.has('calendar.events') && 'changing Google Calendar events',
    scopeGaps.has('drive') && 'attaching Google Drive files to events and sharing them with guests',
  ].filter((feature): feature is string => typeof feature === 'string')

  return (
    <Frame>
      <FramePanel>
        <div className="flex flex-col gap-2.5">
          <Item>
            <ItemMedia className="translate-y-0! self-center!">
              <IconTile>{pluginMark('google')}</IconTile>
            </ItemMedia>

            <ItemContent className="min-w-0">
              <ItemTitle>Google</ItemTitle>
              <ItemDescription className="break-words">
                {connected ? (
                  <>
                    Mail and Calendar, as{' '}
                    <span className="text-foreground">
                      {accounts.find((item) => item.sub === currentSub)?.email ?? account.email}
                    </span>
                  </>
                ) : phase.kind === 'connecting' ? (
                  'Waiting for your browser…'
                ) : needsReconnect ? (
                  'Google stopped accepting this connection. Connect again to this vault.'
                ) : loading ? (
                  'Checking your Google connection…'
                ) : (
                  'Read and triage your Gmail, read your Calendar. This vault only.'
                )}
              </ItemDescription>
              {failure && (
                <p role="alert" className="text-sm text-pretty text-destructive">
                  {failure}
                </p>
              )}
              {waited && syvOnly && (
                <p role="note" className="type-label text-pretty">
                  {BLOCKED_HINT}
                </p>
              )}
            </ItemContent>

            <ItemActions>
              {accounts.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void connect()}
                >
                  Add account
                </Button>
              )}
              {connected ? (
                <>
                  <Button
                    type="button"
                    variant={needsReconsent ? 'default' : 'outline'}
                    size="sm"
                    disabled={busy}
                    onClick={() => void connect()}
                  >
                    {phase.kind === 'connecting' ? 'Connecting…' : 'Reconnect'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label="Disconnect this vault"
                    disabled={busy}
                    onClick={() => {
                      const email = accounts.find((entry) => entry.sub === currentSub)?.email
                      if (currentSub && email && remote)
                        setPendingAction({ kind: 'disconnect', sub: currentSub, email, remote })
                    }}
                  >
                    Disconnect
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" disabled={busy} onClick={() => void connect()}>
                    {phase.kind === 'connecting'
                      ? 'Connecting…'
                      : needsReconnect
                        ? 'Reconnect'
                        : 'Connect'}
                  </Button>
                  {needsReconnect && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        remote && setPendingAction({ kind: 'forget', remote, sub: '', email: '' })
                      }
                    >
                      Forget this vault's connection
                    </Button>
                  )}
                </>
              )}
            </ItemActions>
          </Item>

          {lifecycleError !== null && (
            <p role="alert" className="text-sm text-pretty text-destructive">
              {lifecycleError}
            </p>
          )}

          {readError && (
            <p role="alert" className="text-sm text-pretty text-destructive">
              Could not read the Google connection.{' '}
              <Button size="sm" variant="text" onClick={refreshGoogle}>
                Retry
              </Button>
            </p>
          )}

          {accounts.map((entry) => (
            <Item key={entry.sub} variant="muted" role="group" aria-label={entry.email}>
              <ItemContent>
                <ItemTitle>{entry.email}</ItemTitle>
                <ItemDescription>
                  {entry.sub === currentSub ? 'Used by this vault' : 'Connected account'}
                </ItemDescription>
              </ItemContent>
              {entry.sub === defaultSub && <Badge variant="secondary">Default</Badge>}
              <ItemActions>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || (entry.sub === defaultSub && entry.sub === currentSub)}
                  onClick={() => void chooseAccount(entry.sub)}
                >
                  Use account
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Disconnect ${entry.email}`}
                  disabled={busy}
                  onClick={() =>
                    remote &&
                    setPendingAction({
                      kind: 'disconnect',
                      sub: entry.sub,
                      email: entry.email,
                      remote,
                    })
                  }
                >
                  Disconnect
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Remove ${entry.email} from this vault`}
                  disabled={busy || remote === null}
                  onClick={() =>
                    remote &&
                    setPendingAction({ kind: 'remove', sub: entry.sub, email: entry.email, remote })
                  }
                >
                  Remove account
                </Button>
              </ItemActions>
            </Item>
          ))}

          {connected &&
            (needsReconsent ? (
              <Alert variant="destructive">
                <AlertTitle>Holi needs new permissions</AlertTitle>
                <AlertDescription>
                  {affectedFeatures.length > 0
                    ? `Reconnect to enable ${new Intl.ListFormat('en').format(affectedFeatures)}.`
                    : 'Reconnect to grant the missing permissions.'}
                </AlertDescription>
              </Alert>
            ) : (
              <Item variant="muted">
                <ItemMedia variant="icon">
                  <ShieldCheckIcon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>What Holi may do</ItemTitle>
                  <ItemDescription>
                    Read Gmail and calendars, and mark read, star, archive or trash mail. Holi
                    cannot permanently delete mail. You can explicitly change eligible Calendar
                    events, create meetings and send invitations, and select Drive files to attach
                    and share with event guests.
                  </ItemDescription>
                </ItemContent>
              </Item>
            ))}
          {connected && <MailNotificationsSetting />}
          {connected && <ImageSenders />}
          {connected && remote !== null && currentSub !== null && (
            <MailLabelsSettings
              key={`${remote}:${currentSub}:labels`}
              vault={remote}
              accountSub={currentSub}
            />
          )}
          {connected && remote !== null && currentSub !== null && (
            <MailMarkersSettings
              key={`${remote}:${currentSub}`}
              vault={remote}
              accountSub={currentSub}
            />
          )}

          <ConfirmDialog
            open={pendingAction !== null && pendingAction.remote === remote}
            onOpenChange={(open) => {
              if (!open) setPendingAction(null)
            }}
            title={
              pendingAction?.kind === 'forget'
                ? 'Forget expired Google connections?'
                : pendingAction?.kind === 'remove'
                  ? 'Remove Google account?'
                  : 'Disconnect Google?'
            }
            description={
              pendingAction === null
                ? undefined
                : pendingAction.kind === 'forget'
                  ? `Clear expired connection reminders for ${pendingAction.remote}. Connected accounts are not affected.`
                  : pendingAction.kind === 'remove'
                    ? `Remove ${pendingAction.email} from ${pendingAction.remote}? This affects this vault only. The saved grant remains available to other vaults and is retired only when no vault uses it.`
                    : `Disconnect ${pendingAction.email} from ${pendingAction.remote}? This affects this vault only; it does not revoke the Google grant.`
            }
            confirmLabel={
              pendingAction?.kind === 'forget'
                ? 'Forget'
                : pendingAction?.kind === 'remove'
                  ? 'Remove account'
                  : 'Disconnect'
            }
            destructive
            onConfirm={confirmPendingAction}
          />
          <OAuthClient
            key={remote}
            {...oauthClient}
            beforeChange={(change) => changeAccount(change, false)}
            disabled={changing}
            visible={visible}
          />
        </div>
      </FramePanel>
    </Frame>
  )
}

function ImageSenders(): React.JSX.Element {
  const policy = useAlwaysAllowedSenders()
  const settings = useAtomValue(activeVaultSettingsAtom)
  const reload = useSetAtom(loadVaultSettingsAtom)
  const forget = useForgetImageSenders()
  const setAll = useSetAllSenderImages()
  const sharedPending = useMailImagePolicyPending()
  const [pending, setPending] = useState(false)
  const busy = pending || sharedPending
  const [error, setError] = useState<string | null>(null)
  const [retryAction, setRetryAction] = useState<(() => Promise<void>) | null>(null)
  const run = async (action: () => Promise<void>) => {
    setRetryAction(() => action)
    setPending(true)
    setError(null)
    try {
      await action()
      setRetryAction(null)
    } catch (cause) {
      setError(messageOf(cause, 'Could not save or read the remote image setting.'))
    } finally {
      setPending(false)
    }
  }
  const retryRead = async () => {
    setPending(true)
    setError(null)
    try {
      await reload({ force: true })
    } catch {
      setError('Could not read remote image settings.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Item variant="muted">
      <ItemMedia variant="icon">
        <ImageIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Remote images</ItemTitle>
        <ItemDescription>
          Loading remote images can tell senders when you open mail.{' '}
          {policy.allSenders
            ? 'Images from all senders load automatically.'
            : `Images from ${policy.senders.size} trusted ${policy.senders.size === 1 ? 'sender' : 'senders'} load automatically; others stay blocked.`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label="Always load images from all senders"
          checked={policy.allSenders}
          onCheckedChange={(enabled) => void run(() => setAll(enabled))}
          disabled={busy || settings === null}
        />
        {policy.senders.size > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void run(forget)}
            disabled={busy || settings === null}
          >
            Forget senders
          </Button>
        )}
      </ItemActions>
      {settings === null && error === null && (
        <span role="status" className="flex items-center gap-2">
          Loading remote image settings…
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void retryRead()}
            disabled={pending}
          >
            Retry
          </Button>
        </span>
      )}
      {error !== null && (
        <span role="status" className="flex items-center gap-2">
          {error}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void (retryAction ? run(retryAction) : retryRead())}
            disabled={pending}
          >
            Retry
          </Button>
        </span>
      )}
    </Item>
  )
}
