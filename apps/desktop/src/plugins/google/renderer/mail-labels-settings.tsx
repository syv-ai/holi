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
  const [preferences, setPreferences] = useState<MailLabelPreferences | null>(null)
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

  const update = async (
    enabled: MailLabelId[],
    automatic: boolean,
    boardSync = preferences?.boardSync ?? true,
  ) => {
    if (pending || preferences === null) return
    const attempt = generation.current
    const before = preferences
    const next = { enabled, automatic, boardSync }
    setPreferences({ ...before, ...next })
    setPending(true)
    setError(null)
    try {
      const saved = await googleCap.setMailLabelPreferences(vault, {
        expectedAccountSub: accountSub,
        preferences: next,
        expectedRevision: before.revision,
      })
      if (!current(attempt)) return
      setPreferences(saved)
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
          These local Holi labels replace Gmail labels and categories in Holi. Choose which labels
          can be newly assigned. Existing labels remain visible and removable.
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
              <ItemDescription id="mail-classification-description">
                Enabling approves classification of new mail with whichever agent is selected in
                vault settings, including after you switch agents. It never scans mail history.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Enable automatic mail classification"
                aria-describedby="mail-classification-description"
                checked={preferences.automatic}
                disabled={pending}
                onCheckedChange={(checked) => void update(preferences.enabled, checked)}
              />
            </ItemActions>
          </Item>
          <Item>
            <ItemContent>
              <ItemTitle>Sync actionable mail to board</ItemTitle>
              <ItemDescription id="mail-board-sync-description">
                Reply needed, Action needed and Decision needed sync to private tasks in this vault
                while Tasks is enabled. Completing a task clears these labels. Turning this off
                pauses both directions, keeping existing tasks and labels. Turning it back on
                reconciles them. This is independent of automatic classification and Link to task.
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Sync actionable mail to board"
                aria-describedby="mail-board-sync-description"
                checked={preferences.boardSync}
                disabled={pending}
                onCheckedChange={(checked) =>
                  void update(preferences.enabled, preferences.automatic, checked)
                }
              />
            </ItemActions>
          </Item>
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
