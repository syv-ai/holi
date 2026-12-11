import { useRef } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import {
  activeRemoteAtom,
  activeRemoteRevisionValueAtom,
  openDocumentAtom,
  snapshotAtom,
  useAgentService,
} from '@/plugin-api'
import { useStore } from 'jotai'
import { googleAccountRevisionAtom, useGoogleAccount } from '../account'
import { googleCap } from '../google-cap'
import type { MailAttachment } from '../mail-types'
import { buildAttachmentPrompt } from '../summarize-prompt'

export interface AttachmentRef {
  messageId: string
  index: number
  attachment: MailAttachment
}

export interface AttachmentActions {
  open: (ref: AttachmentRef) => Promise<void>
  startSession: ((ref: AttachmentRef) => Promise<void>) | null
}

export function useAttachmentActions(): AttachmentActions {
  const remote = useAtomValue(activeRemoteAtom)
  const revision = useAtomValue(activeRemoteRevisionValueAtom)
  const accountRevision = useAtomValue(googleAccountRevisionAtom)
  const verified = useGoogleAccount()
  const selectedAccountSub =
    !verified.loading && !verified.readError && verified.currentSub !== null
      ? verified.currentSub
      : null
  const snapshot = useAtomValue(snapshotAtom)
  const store = useStore()
  const openDocument = useSetAtom(openDocumentAtom)
  const agent = useAgentService()
  const saved = useRef(new Map<string, string>())

  function currentRemote(): string {
    if (
      remote === null ||
      store.get(activeRemoteAtom) !== remote ||
      store.get(activeRemoteRevisionValueAtom) !== revision ||
      store.get(googleAccountRevisionAtom) !== accountRevision ||
      selectedAccountSub === null
    )
      throw new Error('The active vault or Google account changed while saving the attachment.')
    return remote
  }

  async function save({ messageId, index, attachment }: AttachmentRef): Promise<string> {
    const currentRemoteAtStart = currentRemote()
    const key = `${currentRemoteAtStart}\n${accountRevision}\n${messageId}\n${index}`
    const known = saved.current.get(key)
    if (
      known !== undefined &&
      [...snapshot.files, ...snapshot.docs].some((file) => file.path === known)
    )
      return known
    const { path } = await googleCap.saveAttachment(currentRemoteAtStart, {
      expectedAccountSub: selectedAccountSub!,
      messageId,
      index,
      filename: attachment.filename,
    })
    currentRemote()
    saved.current.set(key, path)
    return path
  }

  return {
    open: async (ref) => {
      const path = await save(ref)
      currentRemote()
      openDocument(path)
    },
    startSession:
      agent === null
        ? null
        : async (ref) => {
            const path = await save(ref)
            currentRemote()
            const result = await agent.start({
              name: ref.attachment.filename,
              prompt: buildAttachmentPrompt(path),
            })
            if (!result.ok) throw new Error(result.message)
          },
  }
}
