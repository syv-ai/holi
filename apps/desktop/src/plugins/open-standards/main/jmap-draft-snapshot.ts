import { createHash } from 'node:crypto'

export type JmapDraftSnapshotInput = {
  from?: { email?: string }[]
  replyTo?: { email?: string }[]
  to?: { email?: string }[]
  cc?: { email?: string }[]
  bcc?: { email?: string }[]
  subject?: string
  textBody?: { partId: string }[]
  htmlBody?: { partId: string }[]
  bodyValues?: Record<string, { value: string; isTruncated?: boolean; isEncodingProblem?: boolean }>
  attachments?: {
    blobId: string
    name?: string
    type?: string
    size?: number
    cid?: string
  }[]
}

export function jmapDraftSnapshot(email: JmapDraftSnapshotInput, sender: string) {
  const bodyFor = (parts: { partId: string }[] | undefined) =>
    (parts ?? []).map((part) => {
      const item = email.bodyValues?.[part.partId]
      const value = item?.value
      if (typeof value !== 'string' || item?.isTruncated || item?.isEncodingProblem)
        throw new Error('Draft body is incomplete')
      return value
    })
  const text = bodyFor(email.textBody).join('\n')
  const html = bodyFor(email.htmlBody).join('\n')
  const body = [text, html].filter(Boolean).join('\n\n')
  const content = {
    sender,
    replyTo: (email.replyTo ?? []).map((item) => item.email ?? ''),
    to: (email.to ?? []).map((item) => item.email ?? ''),
    cc: (email.cc ?? []).map((item) => item.email ?? ''),
    bcc: (email.bcc ?? []).map((item) => item.email ?? ''),
    subject: email.subject ?? '',
    body,
    attachments: (email.attachments ?? []).map((part) => [
      part.blobId,
      part.name,
      part.type,
      part.size,
      part.cid,
    ]),
  }
  return {
    ...content,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([content, text, html]))
      .digest('hex'),
  }
}
