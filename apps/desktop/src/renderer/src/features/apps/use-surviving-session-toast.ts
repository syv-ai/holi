import { useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

import { useAgentService } from '@/state/agent-service'
import { activeRemoteAtom } from '@/state/vaults'
import { newAppSurvivorsAtom } from './new-app-request'

export function useSurvivingSessionToast(): void {
  const remote = useAtomValue(activeRemoteAtom)
  const survivors = useAtomValue(newAppSurvivorsAtom)
  const setSurvivor = useSetAtom(newAppSurvivorsAtom)
  const agent = useAgentService()
  const shown = useRef(
    new Map<string, { remote: string; toastId: string | number; dismiss: () => void }>(),
  )

  useEffect(() => {
    const current = remote === null ? [] : (survivors[remote] ?? [])
    const ids = new Set(current.map(({ id }) => id))
    for (const [id, entry] of shown.current) {
      if (entry.remote === remote && ids.has(id)) continue
      entry.dismiss()
      toast.dismiss(entry.toastId)
      shown.current.delete(id)
    }

    if (remote === null) return
    for (const survivor of current) {
      if (shown.current.has(survivor.id)) continue
      let visible = true
      const dismiss = () => {
        visible = false
      }
      const forget = () => {
        if (visible) setSurvivor({ remote, survivor: null, id: survivor.id })
      }
      let toastId: string | number
      const open = async (service: NonNullable<typeof agent>, session: string) => {
        try {
          const opened = await service.show({ session, live: true })
          if (opened.ok) {
            forget()
            toast.dismiss(toastId)
          } else if (visible) toast.error(opened.message)
        } catch (err) {
          if (visible) toast.error(err instanceof Error ? err.message : String(err))
        }
      }
      toastId = toast.error(survivor.message, {
        duration: Infinity,
        closeButton: true,
        action:
          agent === null || survivor.sessionId === undefined
            ? undefined
            : {
                label: 'Open session',
                onClick: (event) => {
                  event.preventDefault()
                  void open(agent, survivor.sessionId!)
                },
              },
        onDismiss: forget,
      })
      shown.current.set(survivor.id, { remote, toastId, dismiss })
    }
  }, [agent, remote, setSurvivor, survivors])

  useEffect(
    () => () => {
      for (const entry of shown.current.values()) {
        entry.dismiss()
        toast.dismiss(entry.toastId)
      }
      shown.current.clear()
    },
    [],
  )
}
