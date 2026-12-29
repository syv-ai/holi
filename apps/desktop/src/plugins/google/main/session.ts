import { post, TOKEN_URL } from './loopback-flow'
import { resolveClient, type GoogleClient } from './credentials'
import { EncryptionUnavailableError, type StoredGoogleAuth } from './token-store'

export const GOOGLE_CALENDAR_READ_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly'
export const GOOGLE_CALENDAR_WRITE_SCOPE = 'https://www.googleapis.com/auth/calendar.events'
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.modify',
  GOOGLE_CALENDAR_READ_SCOPE,
  'https://www.googleapis.com/auth/contacts.readonly',
  'https://www.googleapis.com/auth/contacts.other.readonly',
  GOOGLE_CALENDAR_WRITE_SCOPE,
  GOOGLE_DRIVE_SCOPE,
]

const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'

const SCOPE_ALIASES: Record<string, string> = {
  email: 'https://www.googleapis.com/auth/userinfo.email',
  profile: 'https://www.googleapis.com/auth/userinfo.profile',
}

const EXPIRY_SKEW_MS = 60_000

export interface GoogleAccount {
  email: string
}

export class GoogleReconnectRequiredError extends Error {
  constructor() {
    super('the Google connection has expired or been revoked — connect Google again')
    this.name = 'GoogleReconnectRequiredError'
  }
}

export interface AccountRef {
  read(): StoredGoogleAuth | null
  generation(): number
  write(auth: StoredGoogleAuth, expectedGeneration: number): Promise<void>
  remove(): Promise<void>
  expire(expectedGeneration: number): Promise<void>
}

export interface GoogleSessionDeps {
  account: AccountRef
  canPersist?: () => boolean
  client?: () => GoogleClient
  fetch?: typeof globalThis.fetch
  now?: () => number
}

export class GoogleSession {
  #grantIdentity = {}

  get grantIdentity(): object {
    return this.#grantIdentity
  }

  #deps: GoogleSessionDeps
  #listeners = new Set<(account: GoogleAccount | null) => void>()
  #refreshing: Promise<string> | null = null

  constructor(deps: GoogleSessionDeps) {
    this.#deps = deps
  }

  scoped(
    connectionId: string,
    isCurrent: () => boolean,
    dispose?: () => Promise<void>,
    client?: () => GoogleClient,
  ): GoogleSession {
    return new ScopedGoogleSession(this, connectionId, isCurrent, dispose, client)
  }

  get account(): GoogleAccount | null {
    const auth = this.#current()
    return auth === null ? null : { email: auth.email }
  }

  missingScopes(): string[] {
    const auth = this.#current()
    if (auth === null) return []
    const granted = new Set(auth.scopes)
    const has = (scope: string): boolean => {
      if (granted.has(scope)) return true
      const alias = SCOPE_ALIASES[scope]
      if (alias !== undefined && granted.has(alias)) return true
      return Object.entries(SCOPE_ALIASES).some(
        ([short, url]) => url === scope && granted.has(short),
      )
    }
    return GOOGLE_SCOPES.filter((scope) => !has(scope))
  }

  get accountSub(): string | null {
    return this.#current()?.sub ?? null
  }

  get googleSubject(): string | null {
    return this.#current()?.sub ?? null
  }

  async getAccessToken(client?: GoogleClient): Promise<string> {
    const auth = this.#current()
    if (auth === null) throw new GoogleReconnectRequiredError()

    const now = this.#now()
    if (now < auth.expiresAt - EXPIRY_SKEW_MS) return auth.accessToken

    const generation = this.#deps.account.generation()
    this.#refreshing ??= this.#refresh(auth, generation, client).finally(() => {
      this.#refreshing = null
    })
    return this.#refreshing
  }

  async disconnect(): Promise<void> {
    const auth = this.#current()
    if (auth !== null) {
      await post(this.#fetch(), REVOKE_URL, { token: auth.refreshToken }).catch(() => undefined)
    }
    this.#refreshing = null
    await this.#deps.account.remove()
    this.#emit()
  }

  onChange(cb: (account: GoogleAccount | null) => void): () => void {
    this.#listeners.add(cb)
    return () => this.#listeners.delete(cb)
  }

  async #refresh(
    auth: StoredGoogleAuth,
    generation: number,
    selectedClient?: GoogleClient,
  ): Promise<string> {
    if (this.#deps.canPersist?.() === false) throw new EncryptionUnavailableError()
    let body: Record<string, unknown>
    const client = selectedClient ?? auth.client ?? this.#client()
    try {
      body = await post(this.#fetch(), TOKEN_URL, {
        client_id: client.id,
        ...(client.secret === undefined ? {} : { client_secret: client.secret }),
        refresh_token: auth.refreshToken,
        grant_type: 'refresh_token',
      })
    } catch (err) {
      if (
        err instanceof Error &&
        'status' in err &&
        err.status === 400 &&
        'oauthCode' in err &&
        err.oauthCode === 'invalid_grant'
      ) {
        await this.#deps.account.expire(generation)
        this.#emit()
        throw new GoogleReconnectRequiredError()
      }
      throw err
    }

    const updated: StoredGoogleAuth = {
      ...auth,
      accessToken: String(body.access_token),
      expiresAt: this.#now() + Number(body.expires_in) * 1000,
      scopes:
        typeof body.scope === 'string' ? body.scope.split(/\s+/).filter(Boolean) : auth.scopes,
      refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : auth.refreshToken,
    }

    await this.#deps.account.write(updated, generation)
    if (this.#deps.account.generation() !== generation) throw new GoogleReconnectRequiredError()
    return updated.accessToken
  }

  #current(): StoredGoogleAuth | null {
    return this.#deps.account.read()
  }

  #emit(): void {
    const account = this.account
    for (const cb of this.#listeners) cb(account)
  }

  #now(): number {
    return (this.#deps.now ?? (() => Date.now()))()
  }

  #fetch(): typeof globalThis.fetch {
    return this.#deps.fetch ?? globalThis.fetch
  }

  #client(): GoogleClient {
    return this.#deps.client?.() ?? resolveClient(null)
  }
}

class ScopedGoogleSession extends GoogleSession {
  #source: GoogleSession
  #connectionId: string
  #isCurrent: () => boolean
  #dispose?: () => Promise<void>
  #client?: () => GoogleClient

  constructor(
    source: GoogleSession,
    connectionId: string,
    isCurrent: () => boolean,
    dispose?: () => Promise<void>,
    client?: () => GoogleClient,
  ) {
    super({
      account: {
        read: () => null,
        generation: () => 0,
        write: async () => {},
        remove: async () => {},
        expire: async () => {},
      },
    })
    this.#source = source
    this.#connectionId = connectionId
    this.#isCurrent = isCurrent
    this.#dispose = dispose
    this.#client = client
  }

  override get grantIdentity(): object {
    return this.#source.grantIdentity
  }

  get account(): GoogleAccount | null {
    return this.#valid() ? this.#source.account : null
  }

  get accountSub(): string | null {
    return this.#valid() ? this.#connectionId : null
  }

  get googleSubject(): string | null {
    return this.#valid() ? this.#source.googleSubject : null
  }

  missingScopes(): string[] {
    return this.#valid() ? this.#source.missingScopes() : []
  }

  async getAccessToken(): Promise<string> {
    if (!this.#valid()) throw new GoogleReconnectRequiredError()
    const token = await this.#source.getAccessToken(this.#client?.())
    if (!this.#valid()) throw new GoogleReconnectRequiredError()
    return token
  }

  async disconnect(): Promise<void> {
    if (this.#valid()) await this.#dispose?.()
  }

  onChange(cb: (account: GoogleAccount | null) => void): () => void {
    return this.#source.onChange(() => cb(this.account))
  }

  #valid(): boolean {
    return this.#isCurrent() && this.#source.account !== null
  }
}
