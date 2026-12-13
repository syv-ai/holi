import {
  MAIL_LABELS,
  isMailLabelId,
  type MailLabelId,
  type MailLabelPreferences,
  type MailLabelState,
} from '../shared/mail-labels'
import { createMailLabelStore, type MailLabelStoredPreferences } from './mail-label-store'

const DEFAULT_PREFERENCES: MailLabelStoredPreferences = {
  enabled: [...MAIL_LABELS],
  automatic: false,
  boardSync: true,
  revision: 0,
  classificationRevision: 0,
}
const TASK_LABELS = new Set<MailLabelId>(['reply-needed', 'action-needed', 'decision-needed'])
type MutationGuard = () => void | Promise<void>
type Metadata = Pick<MailLabelState, 'subject' | 'webUrl' | 'task'>

export function createMailLabels(userData: string) {
  const store = createMailLabelStore(userData)
  const account = (data: Awaited<ReturnType<typeof store.read>>, id: string) => {
    if (!id) throw new Error('Mail connection is required')
    return (data.accounts[id] ??= {
      threads: Object.create(null),
      preferences: structuredClone(DEFAULT_PREFERENCES),
    })
  }
  const validIds = (ids: unknown): MailLabelId[] => {
    if (!Array.isArray(ids) || ids.some((id) => !isMailLabelId(id)))
      throw new Error('Invalid mail labels')
    return [...new Set(ids)]
  }
  const base = (): MailLabelState => ({ labels: [], revision: 0 })
  const publish = () => {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[google] mail label subscriber failed', error)
      }
    }
  }
  const listeners = new Set<() => void>()
  const mutate = async <T>(run: () => Promise<T>): Promise<T> => {
    const result = await run()
    publish()
    return result
  }
  return {
    read: async (connectionId: string, threadId: string): Promise<MailLabelState> => {
      if (!connectionId || !threadId) throw new Error('Mail connection and thread are required')
      const data = await store.read()
      return structuredClone(data.accounts[connectionId]?.threads[threadId] ?? base())
    },
    change: (
      connectionId: string,
      threadId: string,
      label: MailLabelId,
      present: boolean,
      expectedRevision: number,
      metadata: Metadata = {},
      assertCurrent?: MutationGuard,
    ): Promise<MailLabelState> =>
      mutate(() =>
        store.update((data) => {
          if (!isMailLabelId(label) || !threadId || typeof present !== 'boolean')
            throw new Error('Invalid mail label change')
          const owner = account(data, connectionId)
          if (present && !owner.preferences.enabled.includes(label))
            throw new Error('Mail label is disabled')
          const previous = owner.threads[threadId] ?? base()
          if (previous.revision !== expectedRevision)
            throw new Error('Mail labels changed; refresh and retry')
          const labels = new Set(previous.labels)
          const overrides = new Set(previous.manualOverrides ?? [])
          present ? labels.add(label) : labels.delete(label)
          overrides.add(label)
          if (present) {
            const incompatible =
              label === 'fyi' ? [...TASK_LABELS] : TASK_LABELS.has(label) ? ['fyi' as const] : []
            for (const id of incompatible) {
              labels.delete(id)
              overrides.add(id)
            }
          }
          const state = {
            ...previous,
            ...metadata,
            labels: MAIL_LABELS.filter((id) => labels.has(id)),
            manualOverrides: [...overrides],
            revision: previous.revision + 1,
          }
          owner.threads[threadId] = state
          return { data, result: structuredClone(state) }
        }, assertCurrent),
      ),
    preferences: async (connectionId: string): Promise<MailLabelStoredPreferences> => {
      const data = await store.read()
      return structuredClone(data.accounts[connectionId]?.preferences ?? DEFAULT_PREFERENCES)
    },
    setPreferences: (
      connectionId: string,
      value: Omit<MailLabelPreferences, 'revision'>,
      expectedRevision: number,
      assertCurrent?: MutationGuard,
    ) =>
      mutate(() =>
        store.update((data) => {
          const owner = account(data, connectionId)
          const current = owner.preferences
          if (current.revision !== expectedRevision)
            throw new Error('Mail label preferences changed; refresh and retry')
          const enabled = validIds(value.enabled)
          if (typeof value.automatic !== 'boolean' || typeof value.boardSync !== 'boolean')
            throw new Error('Invalid mail label preferences')
          const classificationChanged =
            current.automatic !== value.automatic ||
            enabled.length !== current.enabled.length ||
            enabled.some((id) => !current.enabled.includes(id))
          owner.preferences = {
            enabled,
            automatic: value.automatic,
            boardSync: value.boardSync,
            revision: current.revision + 1,
            classificationRevision:
              current.classificationRevision + (classificationChanged ? 1 : 0),
          }
          return { data, result: structuredClone(owner.preferences) }
        }, assertCurrent),
      ),
    suggest: (
      connectionId: string,
      threadId: string,
      labels: MailLabelId[],
      capturedRevision: number,
      metadata: Metadata = {},
      assertCurrent?: MutationGuard,
    ): Promise<MailLabelState> =>
      mutate(() =>
        store.update((data) => {
          if (!threadId) throw new Error('Mail thread is required')
          const owner = account(data, connectionId)
          const current = owner.threads[threadId] ?? base()
          if (!owner.preferences.automatic || current.revision !== capturedRevision)
            return { data, result: structuredClone(current) }
          const enabled = new Set(owner.preferences.enabled)
          const overrides = new Set(current.manualOverrides ?? [])
          const next = new Set(current.labels.filter((id) => overrides.has(id)))
          for (const id of validIds(labels)) if (enabled.has(id) && !overrides.has(id)) next.add(id)
          if ([...TASK_LABELS].some((id) => next.has(id))) {
            if (overrides.has('fyi') && next.has('fyi')) {
              for (const id of TASK_LABELS) if (!overrides.has(id)) next.delete(id)
            } else next.delete('fyi')
          }
          const state = {
            ...current,
            ...metadata,
            labels: MAIL_LABELS.filter((id) => next.has(id)),
            revision: current.revision + 1,
          }
          owner.threads[threadId] = state
          return { data, result: structuredClone(state) }
        }, assertCurrent),
      ),
    complete: (
      connectionId: string,
      threadId: string,
      expectedRevision: number,
      assertCurrent?: MutationGuard,
    ): Promise<MailLabelState> =>
      mutate(() =>
        store.update((data) => {
          if (!threadId) throw new Error('Mail thread is required')
          const owner = account(data, connectionId)
          const current = owner.threads[threadId] ?? base()
          if (!owner.preferences.boardSync) throw new Error('Mail board sync is paused')
          if (current.revision !== expectedRevision)
            throw new Error('Mail labels changed; refresh and retry')
          const labels = current.labels.filter((label) => !TASK_LABELS.has(label))
          const state = {
            ...current,
            labels,
            manualOverrides: [...new Set([...(current.manualOverrides ?? []), ...TASK_LABELS])],
            revision: current.revision + 1,
          }
          owner.threads[threadId] = state
          return { data, result: structuredClone(state) }
        }, assertCurrent),
      ),
    list: async (connectionId: string, label: MailLabelId) => {
      if (!isMailLabelId(label)) throw new Error('Invalid mail label')
      const data = await store.read()
      return Object.entries(data.accounts[connectionId]?.threads ?? {})
        .filter(([, state]) => state.labels.includes(label))
        .map(([threadId, state]) => ({ threadId, ...structuredClone(state) }))
    },
    entries: async (connectionId: string) => {
      const data = await store.read()
      return Object.entries(data.accounts[connectionId]?.threads ?? {}).map(
        ([threadId, state]) => ({ threadId, ...structuredClone(state) }),
      )
    },
    purge: (connectionId: string) =>
      mutate(() =>
        store.update((data) => {
          delete data.accounts[connectionId]
          return { data, result: undefined }
        }),
      ),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
