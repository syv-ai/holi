import { useAtomValue } from 'jotai'
import { useState } from 'react'
import {
  breaksOrReordersText,
  everyFolderWrite,
  openedTypes,
  runRuleReasonText,
  shownIdentifier,
} from '@holi/shared'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { DialogBody, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { activeRemoteAtom, type PluginStore } from '@/plugin-api'
import { communityCap } from './community-cap'
import { refreshRows, rowsAtom, type PluginRow } from './state'

function RuleReach({ rule, row }: { rule: string; row: PluginRow }): React.JSX.Element | null {
  const wide = everyFolderWrite(rule)
  if (wide === null) return null
  const { target, type } = wide
  const opened = openedTypes(row).map((name) => name.toLowerCase())
  return (
    <p className="text-muted-foreground">
      {type === null
        ? `A run may create and change every file named ${target} in this vault without asking, in any folder, and everything inside a folder of that name. `
        : `A run may create and change every .${type} file in this vault without asking, in any folder, and everything inside a folder whose name ends in .${type}. `}
      {type !== null &&
        opened.length > 0 &&
        !opened.includes(type.toLowerCase()) &&
        `This plugin does not open .${type} files itself. `}
      This rule does not reach hidden files, .local. files or agent instruction files.
    </p>
  )
}

export function AgentConsent({
  remote,
  row,
  store,
  close,
  isCurrent,
}: {
  remote: string
  row: PluginRow
  store: PluginStore
  close: () => void
  isCurrent: () => boolean
}): React.JSX.Element {
  const activeRemote = useAtomValue(activeRemoteAtom)
  const currentRows = useAtomValue(rowsAtom)
  const current = currentRows?.rows.find((item) => item.id === row.id)
  const token = row.agentApproval?.token
  const provider = row.agentApproval?.provider
  const approvalError = row.agentApproval?.error
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const stillCurrent = () =>
    isCurrent() &&
    activeRemote === remote &&
    currentRows?.remote === remote &&
    current?.running === true &&
    current.agentApproval?.token === token &&
    current.agentApproval?.provider === provider &&
    JSON.stringify(current.agent?.allow) === JSON.stringify(row.agent?.allow)

  const grant = async () => {
    if (busy || token === undefined || !stillCurrent()) {
      if (!stillCurrent()) close()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await communityCap.agentGrant(remote, { id: row.id, token })
      await refreshRows(remote, store)
      close()
    } catch {
      setError('Could not allow agent access. Refresh and try again.')
      await refreshRows(remote, store)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Allow {row.name} to use the agent?</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div className="grid gap-3 type-label text-pretty">
          <p>
            This allows <span className="font-medium">{row.name}</span> in vault{' '}
            <span className="font-mono text-foreground">{remote}</span> to start agent runs using{' '}
            <span className="font-medium">{provider}</span>.
          </p>
          <p>
            The plugin chooses prompts autonomously. Runs may incur costs and send vault data to the
            agent provider. The agent&rsquo;s normal native permission prompts remain in place.
          </p>
          <div>
            <p>Declared agent rules:</p>
            <ul className="mt-1 grid gap-1 list-disc pl-5">
              {row.agent?.allow.map((rule, index) => (
                <li key={`${index}:${rule}`}>
                  {breaksOrReordersText(rule) ? shownIdentifier(rule) : rule}
                  {!row.agentApproval?.refused && <RuleReach rule={rule} row={row} />}
                </li>
              ))}
            </ul>
          </div>
          {provider === 'pi' && (
            <p>Pi warning: these declared allow rules do not limit the tools Pi can use.</p>
          )}
          <p>Changing the agent provider or these rules requires approval again.</p>
          {approvalError !== undefined && (
            <Alert variant="destructive">
              <AlertTitle>
                {row.agentApproval?.refused
                  ? 'Holi refuses these rules'
                  : 'Agent access is unavailable'}
              </AlertTitle>
              <AlertDescription>{runRuleReasonText(approvalError)}</AlertDescription>
            </Alert>
          )}
          {token !== undefined && token !== '' && (
            <p className="break-all font-mono text-muted-foreground">Approval reference: {token}</p>
          )}
          {error !== null && (
            <div className="grid gap-2">
              <p role="alert" className="text-xs text-pretty text-destructive">
                {error}
              </p>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => void grant()}>
                Retry
              </Button>
            </div>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={close}>
          Not now
        </Button>
        <Button
          disabled={busy || token === undefined || approvalError !== undefined || !stillCurrent()}
          onClick={() => void grant()}
        >
          Allow agent access
        </Button>
      </DialogFooter>
    </>
  )
}
