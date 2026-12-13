import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  MAIL_LABELS,
  MAIL_LABEL_NAMES,
  type MailLabelId,
  type MailLabelPreferences,
} from '../shared/mail-labels'
import { googleCap } from './google-cap'

type State = 'loading' | 'ready' | 'error'

export function MailLabelsSettings({
  vault,
  accountSub,
}: {
  vault: string
  accountSub: string
}): React.JSX.Element {
  const identity = `${vault}\u0000${accountSub}`
  const identityRef = useRef(identity)
  const generation = useRef(0)
  if (identityRef.current !== identity) {
    identityRef.current = identity
    generation.current++
  }
  const [state, setState] = useState<State>('loading')
  const [preferences, setPreferences] = useState<
    (MailLabelPreferences & { currentProvider?: string }) | null
  >(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const current = (attempt: number) =>
    identityRef.current === identity && generation.current === attempt

  const load = async () => {
    const attempt = ++generation.current
    setState('loading')
    setPreferences(null)
    setPending(false)
    setError(null)
    try {
      const value = await googleCap.mailLabelPreferences(vault, { expectedAccountSub: accountSub })
      if (!current(attempt)) return
      setPreferences(value)
      setState('ready')
    } catch (cause) {
      if (!current(attempt)) return
      setState('error')
      setError(cause instanceof Error ? cause.message : 'Could not load label preferences.')
    }
  }

  const invalidate = useCallback(() => {
    generation.current++
  }, [])

  useEffect(() => {
    void load()
    return invalidate
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, accountSub, invalidate])

  const update = async (enabled: MailLabelId[], automatic: boolean, approve = false) => {
    if (pending || preferences === null) return
    const attempt = generation.current
    const before = preferences
    const next = { enabled, automatic }
    setPreferences({ ...before, ...next })
    setPending(true)
    setError(null)
    try {
      const saved = await googleCap.setMailLabelPreferences(vault, {
        expectedAccountSub: accountSub,
        preferences: next,
        expectedRevision: before.revision,
        expectedProvider: automatic && approve ? before.currentProvider : undefined,
      })
      if (!current(attempt)) return
      setPreferences({ ...saved, currentProvider: saved.currentProvider ?? before.currentProvider })
      window.dispatchEvent(
        new CustomEvent('holi-mail-labels-changed', {
          detail: { remote: vault, account: accountSub },
        }),
      )
    } catch (cause) {
      if (!current(attempt)) return
      setPreferences(before)
      setError(cause instanceof Error ? cause.message : 'Could not save label preferences.')
    } finally {
      if (current(attempt)) setPending(false)
    }
  }

  return (
    <section aria-labelledby="mail-labels-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 id="mail-labels-heading" className="text-sm font-medium">
          Personal mail labels
        </h3>
        <p className="type-label">
          Choose which labels can be newly assigned. Existing labels remain visible and removable.
        </p>
      </div>
      {state === 'loading' ? (
        <div
          role="status"
          aria-label="Loading personal mail labels"
          className="flex flex-col gap-2"
        >
          {MAIL_LABELS.map((label) => (
            <Skeleton key={label} className="h-10 w-full" />
          ))}
        </div>
      ) : state === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          Could not load personal mail labels. {error}{' '}
          <Button type="button" size="sm" variant="text" onClick={() => void load()}>
            Retry
          </Button>
        </p>
      ) : preferences !== null ? (
        <div className="flex flex-col gap-2">
          {MAIL_LABELS.map((label) => (
            <Item key={label}>
              <ItemContent>
                <ItemTitle>{MAIL_LABEL_NAMES[label]}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={`Enable ${MAIL_LABEL_NAMES[label]}`}
                  checked={preferences.enabled.includes(label)}
                  disabled={pending}
                  onCheckedChange={(checked) =>
                    void update(
                      checked
                        ? [...preferences.enabled, label]
                        : preferences.enabled.filter((item) => item !== label),
                      preferences.automatic,
                    )
                  }
                />
              </ItemActions>
            </Item>
          ))}
          <Item>
            <ItemContent>
              <ItemTitle>Automatic classification</ItemTitle>
              <ItemDescription>
                Uses {preferences.currentProvider ?? 'this vault’s current default agent provider'}{' '}
                after your approval, for new mail only. It never scans mail history. Reply needed,
                Action needed and Decision needed create private tasks in this vault.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Enable automatic mail classification"
                checked={preferences.automatic}
                disabled={pending || !preferences.currentProvider}
                onCheckedChange={(checked) => void update(preferences.enabled, checked, checked)}
              />
            </ItemActions>
          </Item>
          {preferences.automatic &&
            preferences.approvedProvider !== preferences.currentProvider && (
              <Item>
                <ItemContent>
                  <ItemTitle>Automatic classification paused</ItemTitle>
                  <ItemDescription>
                    The selected provider changed. Label edits do not approve a new provider.
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    type="button"
                    size="sm"
                    disabled={pending || !preferences.currentProvider}
                    onClick={() => void update(preferences.enabled, true, true)}
                  >
                    Approve {preferences.currentProvider ?? 'provider'}
                  </Button>
                </ItemActions>
              </Item>
            )}
          {error !== null && (
            <p role="alert" className="text-sm text-destructive">
              Could not save personal mail labels. {error}
            </p>
          )}
          {pending ? (
            <p role="status" className="type-label">
              Saving…
            </p>
          ) : error === null ? (
            <p role="status" className="type-label">
              Saved on this machine.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
