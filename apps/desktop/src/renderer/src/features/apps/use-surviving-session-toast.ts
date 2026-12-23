import { useAtom, useAtomValue } from 'jotai'
import { useEffect } from 'react'
import { toast } from 'sonner'

import { useAgentService } from '@/state/agent-service'
import { activeRemoteAtom } from '@/state/vaults'
import { newAppSurvivorsAtom } from './new-app-request'

export function useSurvivingSessionToast(): void {
  const remote = useAtomValue(activeRemoteAtom)
  const [survivors, setSurvivor] = useAtom(newAppSurvivorsAtom)
  const agent = useAgentService()
  const survivor = remote === null ? undefined : survivors[remote]

  useEffect(() => {
    if (remote === null || survivor === undefined) return
    const { sessionId } = survivor
    let shown = true
    const forget = () => {
      if (shown) setSurvivor({ remote, survivor: null })
    }
    const open = async (service: NonNullable<typeof agent>, session: string) => {
      try {
        const opened = await service.show({ session, live: true })
        if (opened.ok) forget()
        else if (shown) toast.error(opened.message)
      } catch (err) {
        if (shown) toast.error(err instanceof Error ? err.message : String(err))
      }
    }
    const id = toast.error(survivor.message, {
      duration: Infinity,
      closeButton: true,
      action:
        agent === null || sessionId === undefined
          ? undefined
          : {
              label: 'Open session',
              onClick: (event) => {
                event.preventDefault()
                void open(agent, sessionId)
              },
            },
      onDismiss: forget,
    })
    return () => {
      shown = false
      toast.dismiss(id)
    }
  }, [remote, survivor, agent, setSurvivor])
}
