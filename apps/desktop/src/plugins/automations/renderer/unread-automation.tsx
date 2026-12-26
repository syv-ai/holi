import { useAtomValue, useSetAtom } from 'jotai'
import { useState } from 'react'
import { activeRemoteAtom, appModeAtom, openPathAtom } from '@/plugin-api'
import { runRuleReasonText, type UnreadFile } from '@holi/shared'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import { FaultyFileNotice } from '@/composites/faulty-file-notice'
import { Button } from '@/components/ui/button'
import { RunHistory } from './automation-run-history'
import type { ScheduleSummary } from './schedules-cap'
import {
  automationsFaultAtom,
  automationsRunningAtom,
  DELETING_STOPS_ITS_RUN,
  removeAutomationAtom,
} from './state'

export function UnreadAutomation({
  summary,
  file,
}: {
  summary: ScheduleSummary
  file: UnreadFile
}): React.JSX.Element {
  const remote = useAtomValue(activeRemoteAtom)
  const faulted = useAtomValue(automationsFaultAtom) !== null
  const running = useAtomValue(automationsRunningAtom).has(summary.path)
  const remove = useSetAtom(removeAutomationAtom)
  const setMode = useSetAtom(appModeAtom)
  const openPath = useSetAtom(openPathAtom)
  const [removing, setRemoving] = useState(false)
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" data-automation={summary.path}>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-5">
        <h1 className="type-title">{summary.name}</h1>
        <FaultyFileNotice
          title="Faulty schedule file"
          file={file}
          reason={runRuleReasonText(summary.error ?? '')}
          onOpen={() => {
            setMode('documents')
            openPath(file.path)
          }}
        >
          <Button
            size="sm"
            variant="ghost"
            disabled={faulted || remote === null}
            onClick={() => setRemoving(true)}
          >
            Delete…
          </Button>
        </FaultyFileNotice>
        {summary.runs.length > 0 && (
          <section aria-label="Run history" className="flex flex-col gap-3">
            <h2 className="type-eyebrow">Run history</h2>
            <RunHistory runs={summary.runs} />
          </section>
        )}
      </div>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Delete “${summary.name}”?`}
        description={
          summary.local
            ? 'Its file is only on this machine, so deleting it is final.'
            : 'Its file leaves the vault for everyone; git keeps it.'
        }
        confirmLabel="Delete"
        destructive
        onConfirm={() => remove(summary.path)}
      >
        {running && (
          <p role="note" className="text-sm">
            {DELETING_STOPS_ITS_RUN}
          </p>
        )}
      </ConfirmDialog>
    </div>
  )
}
