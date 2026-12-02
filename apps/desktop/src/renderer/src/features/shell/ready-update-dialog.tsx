import { useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { ReleaseNotes, ReleaseNotesLink } from '@/composites/release-notes'
import { useReleaseNotes } from '@/hooks/use-release-notes'
import { installUpdateAtom, updateStatusAtom } from '@/state/updates'

const DISMISSED_KEY = 'holi:ready-update-dismissed'

function dismissalKey(version: string, channel: string): string {
  return `${channel}:${version}`
}

function wasDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(`${DISMISSED_KEY}:${key}`) === 'true'
  } catch {
    return false
  }
}

function saveDismissal(key: string): void {
  try {
    window.localStorage.setItem(`${DISMISSED_KEY}:${key}`, 'true')
  } catch {
    // The prompt remains dismissible when browser storage is unavailable.
  }
}

function hasOpenDialog(): boolean {
  const ownDialog = document
    .querySelector('[data-ready-update-dialog]')
    ?.closest('[role="dialog"], [role="alertdialog"]')
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(
    (dialog) => dialog !== ownDialog,
  )
}

/**
 * A ready update, once per version and channel (docs/features/updates.md):
 * what it brings, from its release notes, and Restart now or Later. Escape
 * puts it off until the window is next shown; Later puts it off for good on
 * this machine.
 */
export function ReadyUpdateDialog(): React.JSX.Element | null {
  const status = useAtomValue(updateStatusAtom)
  const [visible, setVisible] = useState(false)
  const [eligibleKey, setEligibleKey] = useState<string | null>(null)
  const [dialogBlocked, setDialogBlocked] = useState(false)
  const [temporarilyClosed, setTemporarilyClosed] = useState(false)
  const readyKey =
    status?.state === 'ready' && status.availableVersion !== null
      ? dismissalKey(status.availableVersion, status.channel)
      : null

  useEffect(() => {
    let active = true
    let receivedPush = false
    const off = window.holi.window.onVisible((next) => {
      receivedPush = true
      setVisible(next)
      if (next) setTemporarilyClosed(false)
    })
    // Subscribe first, then ask: a show/hide push wins if it races the answer.
    void window.holi.window.isVisible().then(
      (next) => {
        if (active && !receivedPush) setVisible(next)
      },
      () => {
        // The window can close before its initial visibility query answers.
      },
    )
    return () => {
      active = false
      off()
    }
  }, [])

  useEffect(() => {
    setEligibleKey(readyKey !== null && !wasDismissed(readyKey) ? readyKey : null)
    setTemporarilyClosed(false)
  }, [readyKey])

  useEffect(() => {
    const updateBlock = () => setDialogBlocked(hasOpenDialog())
    updateBlock()
    const observer = new MutationObserver(updateBlock)
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    return () => observer.disconnect()
  }, [status?.availableVersion])

  const open =
    visible &&
    !dialogBlocked &&
    !temporarilyClosed &&
    readyKey !== null &&
    eligibleKey === readyKey &&
    status?.state === 'ready'
  if (readyKey === null || eligibleKey !== readyKey || status?.state !== 'ready') return null

  return (
    <ReadyUpdateContent
      version={status.availableVersion ?? ''}
      open={open}
      onClose={() => setTemporarilyClosed(true)}
      onLater={() => {
        saveDismissal(readyKey)
        setEligibleKey(null)
      }}
    />
  )
}

function ReadyUpdateContent({
  version,
  open,
  onClose,
  onLater,
}: {
  version: string
  open: boolean
  onClose: () => void
  onLater: () => void
}): React.JSX.Element {
  const install = useSetAtom(installUpdateAtom)
  const { answer, retry } = useReleaseNotes(version, open)
  const [pending, setPending] = useState(false)

  // The install asks the quit's questions first; a declined one keeps Holi,
  // and this prompt, open with the update still ready.
  const restart = async (): Promise<void> => {
    setPending(true)
    try {
      await install()
    } catch (err) {
      toast.error('Holi could not restart to update.', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose()
      }}
    >
      {/* Nothing focused on open: a stray Enter at launch restarts nothing. */}
      <DialogContent size="lg" scrollable onOpenAutoFocus={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle data-ready-update-dialog>{`Holi ${version} is ready`}</DialogTitle>
          <DialogDescription>
            Restart to install it. Your vault is saved and synced first.
          </DialogDescription>
        </DialogHeader>
        <section className="flex min-h-0 flex-col gap-2">
          <h3 className="type-eyebrow">What’s new</h3>
          <ReleaseNotes answer={answer} onRetry={retry} />
        </section>
        <DialogFooter>
          <div className="sm:me-auto">
            <ReleaseNotesLink answer={answer} />
          </div>
          <Button variant="outline" disabled={pending} onClick={onLater}>
            Later
          </Button>
          <Button disabled={pending} onClick={() => void restart()}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            Restart now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
