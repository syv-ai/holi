import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { openExternal } from '@/plugin-api'
import { googleCap } from '../google-cap'
import { messageOf } from '../google-errors'

type ReadInput = Parameters<typeof googleCap.mailEvents>[1]
export type MailEvent = Awaited<ReturnType<typeof googleCap.mailEvents>>['events'][number]

interface MailEventsState {
  events: MailEvent[]
  bindingRevision: string | null
  settled: boolean
  reading: boolean
  readError: string | null
}

export function useMailEvents({
  remote,
  threadId,
  expectedAccountSub,
  isCurrentGeneration,
}: ReadInput & { remote: string; isCurrentGeneration: () => boolean }) {
  const mounted = useRef(false)
  const [state, setState] = useState<MailEventsState>({
    events: [],
    bindingRevision: null,
    settled: false,
    reading: true,
    readError: null,
  })

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const owns = useCallback(() => mounted.current && isCurrentGeneration(), [isCurrentGeneration])

  const read = useCallback(async () => {
    setState((previous) => ({ ...previous, reading: true, readError: null }))
    try {
      const { events, bindingRevision } = await googleCap.mailEvents(remote, {
        threadId,
        expectedAccountSub,
      })
      if (owns())
        setState({ events, bindingRevision, settled: true, reading: false, readError: null })
    } catch (error) {
      if (owns())
        setState((previous) => ({
          ...previous,
          settled: true,
          reading: false,
          readError: messageOf(error, 'Could not read the events in this mail.'),
        }))
    }
  }, [remote, threadId, expectedAccountSub, owns])

  useEffect(() => {
    void read()
  }, [read])

  const add = async (uid: string) => {
    const { bindingRevision } = state
    if (bindingRevision === null) return
    const inCalendar = await googleCap.addMailEvent(remote, {
      threadId,
      expectedAccountSub,
      expectedBindingRevision: bindingRevision,
      uid,
    })
    if (owns())
      setState((previous) => ({
        ...previous,
        events: previous.events.map((event) =>
          event.uid === uid ? { ...event, inCalendar } : event,
        ),
      }))
  }

  const open = async (url: string) => {
    const { bindingRevision } = state
    if (bindingRevision === null) return
    await googleCap.validateMailInvitationBinding(remote, {
      expectedAccountSub,
      expectedBindingRevision: bindingRevision,
    })
    if (owns()) openExternal(url)
  }

  return { ...state, read, add, open }
}
