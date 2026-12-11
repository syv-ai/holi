import { useEffect, useState } from 'react'
import { ApproveHoliDialog } from './approve-holi-dialog'
import { HoliSettingsDialog } from './holi-settings-dialog'
import { HoliWizardDialog } from './wizard/holi-wizard'

let owner: symbol | null = null
const listeners = new Set<() => void>()

function useOwner(): boolean {
  const [me] = useState(() => Symbol('holi-dialogs'))
  const [, bump] = useState(0)
  useEffect(() => {
    const changed = () => bump((n) => n + 1)
    listeners.add(changed)
    if (owner === null) {
      owner = me
      listeners.forEach((l) => l())
    }
    return () => {
      listeners.delete(changed)
      if (owner === me) {
        owner = null
        listeners.forEach((l) => l())
      }
    }
  }, [me])
  useEffect(() => {
    if (owner === null) {
      owner = me
      listeners.forEach((l) => l())
    }
  })
  return owner === me
}

export function HoliDialogs(): React.JSX.Element | null {
  if (!useOwner()) return null
  return (
    <>
      <ApproveHoliDialog />
      <HoliSettingsDialog />
      <HoliWizardDialog />
    </>
  )
}
