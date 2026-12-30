import { useSetAtom } from 'jotai'
import { Button } from '@/components/ui/button'
import { openSettingsSectionAtom } from '@/plugin-api'
import { providerRecovery, type ProviderOperationError } from '@holi/shared'

export function RecoveryNotice({
  error,
  operation,
  retry,
}: {
  error: ProviderOperationError
  operation: string
  retry?: () => void
}) {
  const openSettings = useSetAtom(openSettingsSectionAtom)
  const recovery = providerRecovery(error, operation)
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
      <span>
        {operation === 'contacts' ? 'Contacts are unavailable. ' : ''}
        {recovery.message} {recovery.next}
      </span>
      {recovery.action === 'retry' && retry && (
        <Button variant="outline" size="xs" onClick={retry}>
          Retry
        </Button>
      )}
      {recovery.action === 'wait' && error.retryAfterMs !== undefined && (
        <span className="type-caption">
          Try again in {Math.ceil(error.retryAfterMs / 1000)} seconds.
        </span>
      )}
      {recovery.action === 'reconnect' && (
        <Button variant="outline" size="xs" onClick={() => openSettings('connections')}>
          Connections
        </Button>
      )}
      {recovery.action === 'manage-plugins' && (
        <Button variant="outline" size="xs" onClick={() => openSettings('plugins')}>
          Plugin settings
        </Button>
      )}
    </div>
  )
}
