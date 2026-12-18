import { navigationEpochAtom } from '@/state/navigation'
import { useStore } from 'jotai'
import { vaultNavigationKeyAtom } from '@/state/vaults'
import { useRequest } from '@/hooks/use-request'
import { openDocumentRequestAtom } from '@/state/open-document'
import { revealInFilesRequestAtom } from '@/state/reveal-in-files'
import { settingsRequestAtom } from '@/state/settings-section'

export function useShellRequests({
  openSettings,
  openTabKey,
  revealFiles,
}: {
  openSettings: () => void
  openTabKey: (id: string) => void
  revealFiles: () => void
}): void {
  const store = useStore()
  useRequest(settingsRequestAtom, () => openSettings())
  useRequest(openDocumentRequestAtom, ({ path, navigation }) => {
    if (navigation === undefined || navigation === store.get(navigationEpochAtom)) openTabKey(path)
  })
  useRequest(revealInFilesRequestAtom, ({ navigation }) => {
    if (navigation === undefined || navigation === store.get(vaultNavigationKeyAtom)) revealFiles()
  })
}
