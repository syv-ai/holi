import { useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useState } from 'react'
import { AppShell } from '@/features/shell/app-shell'
import { Toaster } from '@/components/ui/sonner'
import { OnboardingRitual } from '@/features/onboarding/onboarding-ritual'
import { activeModeAtom } from '@/state/color-scheme'
import { tickNowAtom } from '@/state/clock'
import { useVaultMembers } from '@/state/members'
import { usePlanningFiles } from '@/state/planning'
import { useSettingsFollowDisk } from '@/state/settings'
import { useVaultTheme } from '@/state/vault-theme'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  selectedVaultOpenAttemptedAtom,
  openVaultAtom,
} from '@/state/vaults'

export function VaultHost() {
  const activeRemote = useAtomValue(activeRemoteAtom)
  const activeRemoteRevision = useAtomValue(activeRemoteRevisionValueAtom)
  const openAttempted = useAtomValue(selectedVaultOpenAttemptedAtom)
  const colorMode = useAtomValue(activeModeAtom)
  const openVault = useSetAtom(openVaultAtom)
  const [showAdd, setShowAdd] = useState(false)

  useSettingsFollowDisk()
  useVaultTheme()
  useVaultMembers()
  usePlanningFiles()

  const tickNow = useSetAtom(tickNowAtom)
  useEffect(() => {
    const id = setInterval(() => tickNow(), 30_000)
    return () => clearInterval(id)
  }, [tickNow])

  useEffect(() => {
    if (!activeRemote || openAttempted) return
    void openVault(activeRemote)
      .then((landed) => {
        if (landed) window.holi.vault.openReady()
      })
      .catch((error: unknown) => console.error('[vault] open failed:', error))
  }, [activeRemote, activeRemoteRevision, openAttempted, openVault])

  const addVault = () => setShowAdd(true)

  return (
    <>
      <AppShell onAddVault={addVault} />
      {showAdd && <OnboardingRitual mode="add-vault" onDismiss={() => setShowAdd(false)} />}
      <Toaster theme={colorMode} position="bottom-center" />
    </>
  )
}
