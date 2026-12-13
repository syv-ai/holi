import {
  MAIL_LABELS,
  isMailLabelId,
  type MailLabelId,
  type MailLabelPreferences,
  type MailLabelState,
} from '../shared/mail-labels'
import { createMailLabelStore } from './mail-label-store'

export function createMailLabels(userData: string) {
  const store = createMailLabelStore(userData)
  const account = (data: Awaited<ReturnType<typeof store.read>>, id: string) => {
    if (!id) throw new Error('Mail connection is required')
    return (data.accounts[id] ??= {
      threads: {},
      preferences: { enabled: [], automatic: false, approvedProvider: null, revision: 0 },
    })
  }
  const validIds = (ids: unknown): MailLabelId[] => {
    if (!Array.isArray(ids) || ids.some((id) => !isMailLabelId(id)))
      throw new Error('Invalid mail labels')
    return [...new Set(ids)]
  }
  return {
    read: async (connectionId: string, threadId: string): Promise<MailLabelState> => {
      if (!threadId) throw new Error('Mail thread is required')
      const data = await store.read()
      return structuredClone(
        data.accounts[connectionId]?.threads[threadId] ?? { labels: [], revision: 0 },
      )
    },
    change: (
      connectionId: string,
      threadId: string,
      label: MailLabelId,
      present: boolean,
      expectedRevision: number,
      metadata: { subject?: string; webUrl?: string } = {},
    ) =>
      store.update((data) => {
        if (!isMailLabelId(label) || !threadId) throw new Error('Invalid mail label change')
        const owner = account(data, connectionId)
        const previous = owner.threads[threadId] ?? { labels: [], revision: 0 }
        if (previous.revision !== expectedRevision)
          throw new Error('Mail labels changed; refresh and retry')
        const labels = new Set(previous.labels)
        if (present) labels.add(label)
        else labels.delete(label)
        const state = {
          ...previous,
          ...metadata,
          labels: MAIL_LABELS.filter((id) => labels.has(id)),
          revision: previous.revision + 1,
        }
        owner.threads[threadId] = state
        return { data, result: structuredClone(state) }
      }),
    preferences: async (connectionId: string): Promise<MailLabelPreferences> => {
      const data = await store.read()
      return structuredClone(
        data.accounts[connectionId]?.preferences ?? {
          enabled: [],
          automatic: false,
          approvedProvider: null,
          revision: 0,
        },
      )
    },
    setPreferences: (
      connectionId: string,
      value: Omit<MailLabelPreferences, 'revision'>,
      expectedRevision: number,
      expectedProvider: string,
    ) =>
      store.update((data) => {
        const owner = account(data, connectionId)
        const current = owner.preferences
        if (current.revision !== expectedRevision)
          throw new Error('Mail label preferences changed; refresh and retry')
        const enabled = validIds(value.enabled)
        if (typeof value.automatic !== 'boolean' || !expectedProvider)
          throw new Error('Invalid mail label preferences')
        owner.preferences = {
          enabled,
          automatic: value.automatic,
          approvedProvider: value.automatic ? expectedProvider : null,
          revision: current.revision + 1,
        }
        return { data, result: structuredClone(owner.preferences) }
      }),
    suggest: (
      connectionId: string,
      threadId: string,
      labels: MailLabelId[],
      capturedRevision: number,
      metadata: { subject?: string; webUrl?: string } = {},
    ) =>
      store.update((data) => {
        const owner = account(data, connectionId)
        const current = owner.threads[threadId] ?? { labels: [], revision: 0 }
        const enabled = new Set(owner.preferences.enabled)
        if (!owner.preferences.automatic || current.revision !== capturedRevision)
          return { data, result: structuredClone(current) }
        const next = new Set(current.labels)
        for (const id of validIds(labels)) if (enabled.has(id)) next.add(id)
        const state = {
          ...current,
          ...metadata,
          labels: MAIL_LABELS.filter((id) => next.has(id)),
          revision: current.revision + 1,
        }
        owner.threads[threadId] = state
        return { data, result: structuredClone(state) }
      }),
    complete: (connectionId: string, threadId: string, expectedRevision: number) =>
      store.update((data) => {
        const owner = account(data, connectionId)
        const current = owner.threads[threadId] ?? { labels: [], revision: 0 }
        if (current.revision !== expectedRevision)
          throw new Error('Mail labels changed; refresh and retry')
        const state = { ...current, labels: [], revision: current.revision + 1 }
        owner.threads[threadId] = state
        return { data, result: structuredClone(state) }
      }),
    list: async (connectionId: string, label: MailLabelId) => {
      if (!isMailLabelId(label)) throw new Error('Invalid mail label')
      const data = await store.read()
      return Object.entries(data.accounts[connectionId]?.threads ?? {})
        .filter(([, state]) => state.labels.includes(label))
        .map(([threadId, state]) => ({ threadId, ...structuredClone(state) }))
    },
  }
}
