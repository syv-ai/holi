export const APP_METHODS = [
  'docs.list',
  'docs.read',
  'tasks.list',
  'open',
  'store.get',
  'store.put',
  'store.delete',
  'store.list',
  'vault.recents',
  'docs.render',
  'docs.search',
  'vault.settings',
  'vault.members',
  'vault.history',
  'sync.status',
  'agent.sessions',
  'google.agenda',
  'google.search',
  'tasks.complete',
  'env.get',
  'docs.write',
  'tasks.update',
  'tasks.create',
] as const

export type AppMethod = (typeof APP_METHODS)[number]

/** @public */
export const RENDERER_METHODS = ['open'] as const satisfies readonly AppMethod[]

/** @public */
export interface AppRequest {
  nonce: string
  id: string
  method: AppMethod
  params?: unknown
}

export type AppResponse =
  | { nonce: string; id: string; ok: true; value: unknown }
  | { nonce: string; id: string; ok: false; error: string; code?: string }

const STORE_TOPIC = 'store:'

export function storeTopic(collection: string): string {
  return `${STORE_TOPIC}${collection}`
}

export interface AppPush {
  push: string
  nonce: string
}
