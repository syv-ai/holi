import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { beyondRulesWords } from './agent-run-words'
import { approvePendingAtom, pendingApprovalAtom } from './state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

function Part({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-eyebrow">{label}</span>
      {children}
    </div>
  )
}

export function ApproveHoliDialog(): React.JSX.Element | null {
  const pending = useAtomValue(pendingApprovalAtom)
  const close = useSetAtom(pendingApprovalAtom)
  const approve = useSetAtom(approvePendingAtom)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (pending === null) return null
  const { holi, path } = pending
  const accepts = holi.accepts ?? []
  const allow = holi.allow ?? []
  const words = beyondRulesWords(holi.agentRun)

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (next) return
        setError(null)
        close(null)
      }}
    >
      <DialogContent size="md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {holi.status === 'changed'
              ? `${holi.name} has changed`
              : `Run ${holi.name} on this machine?`}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-4">
            <p className="type-label">
              {holi.status === 'changed'
                ? 'What it does changed since you approved it here, by a pull or by an edit. Read it again.'
                : 'It is a file in the vault, which anyone who can push can change. Approving runs what it says now; a change asks again.'}{' '}
              {path !== undefined && (
                <>
                  It starts on <code className="font-mono text-xs">{path}</code>, in the Agents
                  view.{' '}
                </>
              )}
              {holi.provider === 'pi' ? (
                <>
                  This runs with Pi. The `allow` rules are not enforced by Pi; it has no per-tool
                  approval prompts, so it may act without asking, including sending mail. Pi also
                  runs with your normal filesystem permissions and is not sandboxed to the requested
                  document. It can read and change other files your account can access.
                </>
              ) : (
                <>
                  {words.approval}{' '}
                  {holi.agentRun?.holiCommands === false ? (
                    <span role="note">
                      Its memory is notes, and is not part of what you approve. On this
                      machine&apos;s agent a run cannot reach Holi: it reads those notes without
                      adding to them.
                    </span>
                  ) : (
                    'Its memory is notes its runs keep, and is not part of what you approve.'
                  )}
                  {holi.agentRun?.reports === 'last-message' &&
                    ' Its last message about a document you send is its report.'}
                </>
              )}
            </p>
            <Part label="Soul">
              <p className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-xl bg-foreground/[0.04] p-2.5 text-sm leading-relaxed">
                {holi.soul === undefined || holi.soul === '' ? 'Empty.' : holi.soul}
              </p>
            </Part>
            <Part
              label={holi.provider === 'pi' ? 'Configured allow rules (not enforced)' : words.rules}
            >
              {holi.provider === 'pi' ? (
                allow.length === 0 ? (
                  <p className="type-label">No rules configured.</p>
                ) : (
                  <p className="rounded-xl bg-foreground/[0.04] p-2.5 font-mono text-xs leading-relaxed">
                    {allow.map((r) => (
                      <span key={r} className="block">
                        {r}
                      </span>
                    ))}
                  </p>
                )
              ) : allow.length === 0 ? (
                <p className="type-label">{words.noRules}</p>
              ) : (
                <p className="rounded-xl bg-foreground/[0.04] p-2.5 font-mono text-xs leading-relaxed">
                  {allow.map((r) => (
                    <span key={r} className="block">
                      {r}
                    </span>
                  ))}
                </p>
              )}
            </Part>
            <div className="flex flex-wrap gap-2">
              <Badge variant="secondary">Model: {holi.model ?? 'default'}</Badge>
              <Badge variant="secondary">
                Takes: {accepts.length === 0 ? 'any document' : accepts.join(', ')}
              </Badge>
            </div>
          </div>
        </DialogBody>
        <DialogFooter
          status={error !== null && <p className="text-sm text-destructive">{error}</p>}
        >
          <Button variant="ghost" onClick={() => close(null)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setError(null)
              void approve().then((res) => {
                setBusy(false)
                if (!res.ok) setError(res.message)
              })
            }}
          >
            {path === undefined ? 'Approve' : 'Approve and send'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
