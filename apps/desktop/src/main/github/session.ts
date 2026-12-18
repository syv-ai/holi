import { GitHubApi, type Viewer } from './api'
import { startDeviceFlow, type DeviceFlow, type DeviceFlowResult } from './device-flow'
import { TokenStore, type StoredAuth } from './token-store'

const CLIENT_ID = 'Ov23liwgXQvw5gAGwqAL'

const SCOPES = ['repo', 'read:user', 'read:org']

export interface SessionDeps {
  store: TokenStore
  clientId?: string
  fetch?: typeof globalThis.fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export class GitHubSession {
  #deps: SessionDeps
  #auth: StoredAuth | null
  #listeners = new Set<(viewer: Viewer | null) => void>()
  #generationListeners = new Set<() => void>()
  #generation = 0
  #storeWork: Promise<void> = Promise.resolve()
  #attempt: { generation: number; invalidated: boolean; flow?: DeviceFlow } | null = null
  readonly api: GitHubApi

  private constructor(deps: SessionDeps, auth: StoredAuth | null) {
    this.#deps = deps
    this.#auth = auth
    this.api = new GitHubApi({
      token: () => this.token(),
      credentialIdentity: () => this.#auth,
      onUnauthorized: (_token, identity) => {
        if (identity !== null && this.#auth === identity) return this.#forget(false)
      },
      fetch: deps.fetch,
    })
  }

  static async load(deps: SessionDeps): Promise<GitHubSession> {
    return new GitHubSession(deps, await deps.store.read())
  }

  get viewer(): Viewer | null {
    if (this.#auth === null) return null
    const { accountId, login, name, avatarUrl } = this.#auth
    return { accountId, login, name, avatarUrl }
  }

  token(): string | null {
    return this.#auth?.token ?? null
  }

  get generation(): number {
    return this.#generation
  }

  async signIn(): Promise<DeviceFlow> {
    const attempt = this.#beginAttempt()
    const flow = await startDeviceFlow({
      clientId: this.#clientId(),
      scopes: SCOPES,
      fetch: this.#deps.fetch,
      now: this.#deps.now,
      sleep: this.#deps.sleep,
    })
    attempt.flow = flow
    if (attempt.invalidated) flow.cancel()

    let wait: Promise<DeviceFlowResult> | null = null
    return {
      code: flow.code,
      cancel: () => {
        this.#invalidate(attempt)
        flow.cancel()
      },
      wait: () => {
        if (wait !== null) return wait
        wait = (async (): Promise<DeviceFlowResult> => {
          const result = await flow.wait()
          if (!this.#isCurrent(attempt)) return { kind: 'cancelled' }
          if (result.kind !== 'granted') return result
          return this.#adopt(attempt, result.token, result.scopes)
        })()
        return wait
      },
    }
  }

  async signOut(): Promise<void> {
    await this.#forget()
  }

  onChange(cb: (viewer: Viewer | null) => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  onGenerationChange(cb: () => void): () => void {
    this.#generationListeners.add(cb)
    return () => this.#generationListeners.delete(cb)
  }

  #beginAttempt(): { generation: number; invalidated: boolean; flow?: DeviceFlow } {
    if (this.#attempt !== null) this.#invalidate(this.#attempt)
    for (const cb of this.#generationListeners) cb()
    const attempt = { generation: ++this.#generation, invalidated: false } as {
      generation: number
      invalidated: boolean
      flow?: DeviceFlow
    }
    this.#attempt = attempt
    return attempt
  }

  #invalidate(attempt: { generation: number; invalidated: boolean; flow?: DeviceFlow }): void {
    if (attempt.invalidated) return
    attempt.invalidated = true
    attempt.flow?.cancel()
    if (this.#attempt === attempt) {
      for (const cb of this.#generationListeners) cb()
      this.#generation++
      this.#attempt = null
    }
  }

  #isCurrent(attempt: { generation: number; invalidated: boolean }): boolean {
    return (
      !attempt.invalidated && this.#attempt === attempt && attempt.generation === this.#generation
    )
  }

  async #adopt(
    attempt: { generation: number; invalidated: boolean },
    token: string,
    scopes: string[],
  ): Promise<DeviceFlowResult> {
    const lookup = new GitHubApi({ token: () => token, fetch: this.#deps.fetch })
    const viewer = await lookup.viewer()
    if (!this.#isCurrent(attempt)) return { kind: 'cancelled' }
    const auth = { token, scopes, ...viewer }

    return this.#serializeStore(async () => {
      if (!this.#isCurrent(attempt)) return { kind: 'cancelled' } as const
      const prepared = await this.#deps.store.prepare(auth)
      if (!this.#isCurrent(attempt)) {
        await prepared.discard()
        return { kind: 'cancelled' } as const
      }
      try {
        prepared.publish()
      } catch (error) {
        await prepared.discard()
        throw error
      }
      for (const cb of this.#generationListeners) cb()
      this.#generation++
      this.#auth = auth
      this.#attempt = null
      this.#emit()
      return { kind: 'granted', token, scopes }
    })
  }

  async #forget(cancelAttempt = true): Promise<void> {
    if (cancelAttempt && this.#attempt !== null) this.#invalidate(this.#attempt)
    for (const cb of this.#generationListeners) cb()
    this.#generation++
    if (!cancelAttempt && this.#attempt !== null) this.#attempt.generation = this.#generation
    this.#auth = null
    await this.#serializeStore(() => {
      if (!cancelAttempt && this.#auth !== null) return Promise.resolve()
      return this.#deps.store.clear()
    })
    this.#emit()
  }

  #serializeStore<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#storeWork.then(operation)
    this.#storeWork = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  #emit(): void {
    const viewer = this.viewer
    for (const cb of this.#listeners) cb(viewer)
  }

  #clientId(): string {
    return this.#deps.clientId ?? process.env.HOLI_GITHUB_CLIENT_ID ?? CLIENT_ID
  }
}
