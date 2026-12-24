export async function drainShutdown(steps: {
  stopBackground(): Promise<void>
  stopPlugins(): Promise<void>
  closeTerminals(): Promise<void>
  disposeUpdater(): void
  settleVault(): Promise<void>
  closeVaults(): Promise<void>
  closeBridge(): Promise<void>
}): Promise<void> {
  await steps.stopBackground()
  await steps.stopPlugins()
  await steps.closeTerminals()
  steps.disposeUpdater()
  await steps.settleVault()
  await steps.closeVaults()
  await steps.closeBridge()
}

interface QuitVault {
  commitNow(): Promise<unknown>
  pushNow(): Promise<unknown>
}

export async function settleVaultsForQuit(vaults: {
  list(): Promise<readonly { remote: string }[]>
  get(remote: string): QuitVault | null
}): Promise<void> {
  const entries = await vaults.list().catch((err: unknown) => {
    console.error('[quit] the vault list cannot be read:', err)
    return []
  })
  for (const { remote } of entries) await settleVaultForQuit(vaults.get(remote))
}

async function settleVaultForQuit(vault: QuitVault | null): Promise<void> {
  if (vault === null) return
  await vault.commitNow().catch((err: unknown) => console.error('[quit] commit failed:', err))
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve()
        .then(() => vault.pushNow())
        .catch((err: unknown) => console.error('[quit] push failed:', err)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1_000)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
