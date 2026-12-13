import { useAtomValue } from 'jotai'
import { useSessionTabs } from '@/hooks/use-session-tabs'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { focusedView } from '@/state/shell-workspace'

export function SessionTabsHost() {
  useSessionTabs(focusedView(useAtomValue(shellWorkspaceAtom)))
  return null
}
