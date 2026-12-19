import { useAtomValue, useSetAtom } from 'jotai'
import { useWindowGlass } from '@/state/window-glass'
import { useEffect, useState } from 'react'
import { OnboardingRitual } from '@/features/onboarding/onboarding-ritual'
import { SignIn } from '@/features/auth/sign-in'
import { VaultHost } from '@/features/shell/vault-host'
import { Splash } from '@/features/shell/splash'
import { useDockIcon } from '@/lib/app-icon'
import { useColorScheme } from '@/state/color-scheme'
import { useEditorFont } from '@/state/editor-font'
import { useVimKeyRepeat } from '@/state/preferences'
import { loadSessionAtom, sessionAtom } from '@/state/session'
import { loadVaultsAtom, vaultsAtom, vaultsLoadedAtom } from '@/state/vaults'

export function App() {
  const session = useAtomValue(sessionAtom)
  const vaults = useAtomValue(vaultsAtom)
  const vaultsLoaded = useAtomValue(vaultsLoadedAtom)
  const loadSession = useSetAtom(loadSessionAtom)
  const loadVaults = useSetAtom(loadVaultsAtom)

  useColorScheme()
  useWindowGlass()
  useEditorFont()
  useDockIcon()
  useVimKeyRepeat()

  useEffect(() => {
    void loadSession()
  }, [loadSession])
  useEffect(() => {
    if (session) void loadVaults()
  }, [session, loadVaults])

  const [dryRunOnboarding, setDryRunOnboarding] = useState(false)
  useEffect(() => window.holi.dev.onTestOnboarding(() => setDryRunOnboarding(true)), [])

  if (session === undefined) return <Splash />
  if (session === null) return <SignIn />
  if (!vaultsLoaded) return <Splash />
  if (vaults.length === 0) return <OnboardingRitual mode="first-run" />
  if (dryRunOnboarding) {
    return (
      <>
        <VaultHost />
        <OnboardingRitual mode="first-run" dryRun onDismiss={() => setDryRunOnboarding(false)} />
      </>
    )
  }
  return <VaultHost />
}
