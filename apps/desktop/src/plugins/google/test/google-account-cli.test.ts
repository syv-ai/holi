import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyVaultSnapshot } from '@holi/shared'
import { resolveArgv } from '../../../main/bridge/cli'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import type { GoogleAccountsManager } from '../main/accounts'
import { GoogleApi } from '../main/api'
import { openGoogleCache } from '../main/cache'
import { createGoogleData, type GoogleData } from '../main/data'
import { draftFingerprint } from '../main/scheduled-send'
import type { GoogleSession } from '../main/session'
import {
  disposeGoogleCapabilities,
  googleCapabilities,
  GOOGLE_NAMESPACES,
} from '../main/capabilities'

afterEach(() => vi.unstubAllGlobals())

type Account = { sub: string; email: string; token: string; remote?: string }

function rig() {
  const accounts: Account[] = [
    {
      sub: 'connection-primary',
      email: 'same@example.test',
      token: 'primary-token',
    },
    {
      sub: 'connection-secondary',
      email: 'second@example.test',
      token: 'secondary-token',
    },
  ]
  let defaultId: string | null = accounts[0]!.sub
  const sessions = new Map<Account, GoogleSession>()
  const data = new Map<
    GoogleSession,
    { data: GoogleData; cache: ReturnType<typeof openGoogleCache> }
  >()
  let tokenReads = 0
  let revoked = false
  let holdToken: (() => void) | undefined
  let holdSendResponse: (() => void) | undefined
  let sendResponseStarted: (() => void) | undefined
  let tokenStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => (tokenStarted = resolve))
  const calls: { url: string; authorization: string | null; method: string }[] = []
  const bindingFor = async (remote: string, id?: string) => {
    const account = accounts.find(
      (item) => item.sub === (id ?? defaultId) && (item.remote ?? 'target/remote') === remote,
    )
    if (!account) return null
    let session = sessions.get(account)
    if (!session) {
      session = {
        accountSub: account.sub,
        account: { email: account.email },
        missingScopes: () => [],
        getAccessToken: async () => {
          tokenReads++
          tokenStarted?.()
          if (holdToken) await new Promise<void>((resolve) => (holdToken = resolve))
          return account.token
        },
      } as unknown as GoogleSession
      sessions.set(account, session)
    }
    const defaultAtAdmission = defaultId
    return {
      session,
      revision: account.sub,
      isCurrent: () =>
        !revoked &&
        accounts.includes(account) &&
        (id !== undefined || defaultId === defaultAtAdmission),
    }
  }
  const manager = {
    list: (remote: string) =>
      accounts
        .filter((item) => (item.remote ?? 'target/remote') === remote)
        .map(({ sub, email }) => ({ sub, email })),
    bindingFor,
    sessionFor: async (remote: string, sub?: string) => {
      const binding = await bindingFor(remote, sub)
      return binding?.session ?? null
    },
    overview: async (remote: string) => ({
      remote,
      state: defaultId ? 'connected' : 'not-connected',
      defaultSub: defaultId,
      account: accounts.find((item) => item.sub === defaultId)
        ? { ...accounts.find((item) => item.sub === defaultId), missingScopes: [], otherVaults: 0 }
        : null,
      accounts: accounts
        .filter((item) => (item.remote ?? 'target/remote') === remote)
        .map(({ sub, email }) => ({ sub, email, missingScopes: [] })),
      client: { id: 'synthetic-client', source: 'shipped' },
    }),
  } as unknown as GoogleAccountsManager
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        authorization: new Headers(init?.headers).get('Authorization'),
      })
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      let response: unknown = {}
      if (path.endsWith('/calendarList'))
        response = { items: [{ id: 'primary', primary: true, accessRole: 'owner' }] }
      else if (path.endsWith('/events/invitation'))
        response = {
          id: 'invitation',
          etag: '"invite-1"',
          attendees: [{ email: 'second@example.test', self: true }],
        }
      else if (
        path.endsWith('/events/event1') ||
        (path.endsWith('/events') && init?.method === 'POST')
      )
        response = {
          id: 'event1',
          summary: 'Meeting',
          organizer: { self: true },
          start: { dateTime: '2026-01-01T10:00:00Z' },
          end: { dateTime: '2026-01-01T11:00:00Z' },
        }
      else if (path.endsWith('/events')) response = { items: [] }
      else if (path.endsWith('/threads/t1'))
        response = {
          id: 't1',
          messages: [
            {
              id: 'm1',
              threadId: 't1',
              payload: {
                mimeType: 'text/plain',
                headers: [
                  { name: 'From', value: 'sender@example.test' },
                  { name: 'To', value: 'second@example.test' },
                  { name: 'Subject', value: 'Hello' },
                  { name: 'Message-ID', value: '<m1@example.test>' },
                ],
                body: { data: 'aGVsbG8=' },
              },
            },
          ],
        }
      else if (path.endsWith('/threads')) response = { threads: [], resultSizeEstimate: 0 }
      else if (path.endsWith('/sendAs'))
        response = { sendAs: [{ sendAsEmail: 'second@example.test', isPrimary: true }] }
      else if (path.endsWith('/drafts')) response = { id: 'd1', message: { id: 'm1' } }
      else if (path.endsWith('/send')) {
        response = { id: 'sent1', threadId: 't1' }
        if (holdSendResponse) {
          sendResponseStarted?.()
          const wait = new Promise<void>((resolve) => (holdSendResponse = resolve))
          return {
            ok: true,
            status: 200,
            json: async () => {
              await wait
              return response
            },
          } as Response
        }
      }
      return Response.json(response)
    }),
  )
  const dataForSession = (session: GoogleSession) => {
    let owned = data.get(session)
    if (!owned) {
      const cache = openGoogleCache(':memory:')
      owned = {
        cache,
        data: createGoogleData({
          api: () => new GoogleApi({ accessToken: () => session.getAccessToken() }),
          cache,
        }),
      }
      data.set(session, owned)
    }
    return owned.data
  }
  const capabilities = googleCapabilities({
    sendQuestion: async () => {},
    accounts: manager,
    dataFor: async (remote) => {
      const binding = await bindingFor(remote)
      return binding ? dataForSession(binding.session) : null
    },
    dataForSession,
    settings: {
      read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
      write: async () => {},
    },
  })
  const registry = createCapabilityRegistry()
  registry.register(GOOGLE_NAMESPACES, capabilities)
  const context = {
    remote: 'target/remote',
    root: '/unused',
    bundle: null,
    snapshot: async () => emptyVaultSnapshot(),
    claims: async () => [],
    core: noCoreServices(),
  }
  const run = async (argv: string[], door: 'cli' | 'ui' = 'cli') => {
    const request = resolveArgv(['google', ...argv], registry.commands(), 'synthetic body')
    if (request.kind !== 'run') throw new Error(`expected run, got ${request.kind}`)
    return registry.run(request.name, door, context, request.params)
  }
  return {
    run,
    respondFromUi: (params: Record<string, unknown>) =>
      registry.run('google.respond', 'ui', context, params),
    calls,
    tokenReads: () => tokenReads,
    accounts,
    dispose: () => {
      disposeGoogleCapabilities(capabilities)
      for (const owned of data.values()) owned.cache.close()
    },
    clearDefault: () => {
      defaultId = null
    },
    setDefault: (sub: string) => {
      defaultId = sub
    },
    revoke: () => {
      revoked = true
    },
    hold: () => {
      holdToken = () => {}
    },
    release: () => {
      holdToken?.()
      holdToken = undefined
    },
    started,
    holdSendResponse: () => {
      const waiting = new Promise<void>((resolve) => (sendResponseStarted = resolve))
      holdSendResponse = () => {}
      return waiting
    },
    releaseSendResponse: () => holdSendResponse?.(),
  }
}

const api = ['api', 'GET', 'gmail/v1/users/me/messages']

describe('Google CLI account selection', () => {
  it('keeps an accepted reply successful when the default changes during response decoding', async () => {
    const rigged = rig()
    const responseStarted = rigged.holdSendResponse()
    try {
      const reviewed = await rigged.run([
        'outgoing-review',
        '--thread',
        't1',
        '--account',
        'connection-primary',
      ])
      const fingerprint = (reviewed.value as { fingerprint: string }).fingerprint
      const pending = rigged.run([
        'reply',
        't1',
        '--account',
        'connection-primary',
        '--fingerprint',
        fingerprint,
      ])
      await responseStarted
      rigged.setDefault('connection-secondary')
      rigged.releaseSendResponse()
      const receipt = await pending
      expect(receipt.value).toEqual({ id: 'sent1' })
      expect(rigged.calls.filter((call) => call.url.endsWith('/messages/send'))).toHaveLength(1)
    } finally {
      rigged.releaseSendResponse()
      rigged.dispose()
    }
  })
  it('UI RSVP uses the selected account and exact calendar instead of the vault default', async () => {
    const rigged = rig()
    try {
      await rigged.respondFromUi({
        id: 'invitation',
        calendarId: 'invites@example.test',
        answer: 'tentative',
        expectedAccountSub: 'connection-secondary',
      })
      expect(rigged.calls).toEqual([
        {
          method: 'GET',
          url: 'https://www.googleapis.com/calendar/v3/calendars/invites%40example.test/events/invitation',
          authorization: 'Bearer secondary-token',
        },
        {
          method: 'PATCH',
          url: 'https://www.googleapis.com/calendar/v3/calendars/invites%40example.test/events/invitation?sendUpdates=all',
          authorization: 'Bearer secondary-token',
        },
      ])
    } finally {
      rigged.dispose()
    }
  })

  it('UI RSVP refuses an unbound account before contacting Google', async () => {
    const rigged = rig()
    try {
      await expect(rigged.respondFromUi({ id: 'invitation', answer: 'accepted' })).rejects.toThrow(
        /expectedAccountSub/,
      )
      expect(rigged.calls).toEqual([])
    } finally {
      rigged.dispose()
    }
  })

  it('UI RSVP cannot dispatch after its account binding was removed during token retrieval', async () => {
    const rigged = rig()
    rigged.hold()
    const response = rigged.respondFromUi({
      id: 'invitation',
      answer: 'accepted',
      expectedAccountSub: 'connection-secondary',
    })
    const refused = expect(response).rejects.toThrow(/account changed/i)
    try {
      await rigged.started
      rigged.revoke()
      rigged.release()
      await refused
      expect(rigged.calls).toEqual([])
    } finally {
      rigged.release()
      rigged.dispose()
    }
  })

  it('selects by opaque ID or case-insensitive email and otherwise uses the target remote default', async () => {
    const rigged = rig()
    try {
      await rigged.run([...api, '--account', 'connection-secondary'])
      await rigged.run([...api, '--account', 'SECOND@example.test'])
      await rigged.run(api)
      expect(rigged.calls.map((call) => call.authorization)).toEqual([
        'Bearer secondary-token',
        'Bearer secondary-token',
        'Bearer primary-token',
      ])
      expect(rigged.calls.every((call) => call.url.includes('/gmail/v1/users/me/messages'))).toBe(
        true,
      )
    } finally {
      rigged.dispose()
    }
  })

  it('rejects unknown, foreign, ambiguous, empty, and repeated account selectors before requests', async () => {
    const rigged = rig()
    rigged.accounts.push(
      {
        sub: 'other-client-same',
        email: 'same@example.test',
        token: 'foreign-token',
      },
      {
        sub: 'foreign-connection',
        email: 'foreign@example.test',
        token: 'foreign-token',
        remote: 'another/remote',
      },
    )
    try {
      for (const selector of ['missing', 'foreign-connection', 'same@example.test', '']) {
        await expect(rigged.run([...api, '--account', selector])).rejects.toThrow()
      }
      await expect(
        rigged.run([
          ...api,
          '--account',
          'connection-primary',
          '--account',
          'connection-secondary',
        ]),
      ).rejects.toThrow()
      expect(rigged.calls).toEqual([])
      expect(rigged.tokenReads()).toBe(0)
    } finally {
      rigged.dispose()
    }
  })

  it('refuses a binding revoked while its token is being obtained', async () => {
    const rigged = rig()
    rigged.hold()
    try {
      const pending = expect(
        rigged.run([...api, '--account', 'connection-secondary']),
      ).rejects.toThrow()
      await rigged.started
      rigged.revoke()
      rigged.release()
      await pending
      expect(rigged.calls).toEqual([])
    } finally {
      rigged.release()
      rigged.dispose()
    }
  })

  it('does not allow the UI door to supply the CLI-only account selector', async () => {
    const rigged = rig()
    try {
      await expect(
        rigged.run(['search', '--account', 'connection-secondary'], 'ui'),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
      expect(rigged.calls).toEqual([])
    } finally {
      rigged.dispose()
    }
  })
})

const commands = [
  ['agenda'],
  ['search'],
  ['read', 't1'],
  ['mark-read', 't1'],
  ['star', 't1'],
  ['archive', 't1'],
  ['trash', 't1'],
  ['draft', '--to', 'recipient@example.test', '--subject', 'Hello'],
  [
    'send',
    '--draft',
    'd1',
    '--fingerprint',
    draftFingerprint({
      draftId: 'd1',
      threadId: null,
      from: null,
      replyTo: null,
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      markdown: null,
      html: null,
      text: '',
      foreign: true,
      attachments: [],
    }),
  ],
  ['reply', 't1'],
  [
    'schedule',
    '--title',
    'Meeting',
    '--start',
    '2026-01-01T10:00:00Z',
    '--end',
    '2026-01-01T11:00:00Z',
  ],
  ['reschedule', 'event1', '--title', 'Moved'],
  ['unschedule', 'event1'],
  ['respond', 'invitation', '--yes', '--comment', 'See you there', '--calendarId', 'primary'],
  api,
]

describe('selected-account Google operations', () => {
  it.each(commands.map((args) => [args[0], args] as const))(
    '%s uses only the chosen connection without changing the default',
    async (_verb, args) => {
      const selected = rig()
      try {
        let selectedArgs = [...args]
        if (args[0] === 'reply' || args[0] === 'respond') {
          const reviewArgs =
            args[0] === 'reply'
              ? ['outgoing-review', '--thread', 't1']
              : ['outgoing-review', '--invitation', 'invitation']
          const reviewed = await selected.run([...reviewArgs, '--account', 'connection-secondary'])
          selectedArgs = [
            ...args,
            '--fingerprint',
            (reviewed.value as { fingerprint: string }).fingerprint,
          ]
        }
        await selected.run([...selectedArgs, '--account', 'connection-secondary'])
        expect(selected.calls.length).toBeGreaterThan(0)
        expect(selected.calls.map((call) => call.authorization)).toEqual(
          selected.calls.map(() => 'Bearer secondary-token'),
        )
        selected.calls.length = 0
        await selected.run(api)
        expect(selected.calls.map((call) => call.authorization)).toEqual(['Bearer primary-token'])
      } finally {
        selected.dispose()
      }
    },
  )

  it.each([false, true])(
    'does not redirect a held request when the default changes (explicit: %s)',
    async (explicit) => {
      const selected = rig()
      selected.hold()
      const pending = selected.run(explicit ? [...api, '--account', 'connection-secondary'] : api)
      const outcome = pending.then(
        () => 'completed',
        () => 'refused',
      )
      try {
        await selected.started
        selected.setDefault('connection-secondary')
        selected.release()
        expect(await outcome).toBe(explicit ? 'completed' : 'refused')
        expect(selected.calls.map((call) => call.authorization)).toEqual(
          explicit ? ['Bearer secondary-token'] : [],
        )
      } finally {
        selected.release()
        selected.dispose()
      }
    },
  )

  it('does not silently promote another account when the default is absent', async () => {
    const selected = rig()
    selected.clearDefault()
    try {
      await expect(selected.run(api)).rejects.toMatchObject({ code: 'UNAVAILABLE' })
      expect(selected.calls).toEqual([])
      expect(selected.tokenReads()).toBe(0)
      await selected.run([...api, '--account', 'second@example.test'])
      expect(selected.calls.map((call) => call.authorization)).toEqual(['Bearer secondary-token'])
    } finally {
      selected.dispose()
    }
  })

  it('lists only vault-owned selectable connection IDs and the default', async () => {
    const selected = rig()
    selected.accounts.push({
      sub: 'foreign',
      email: 'private@example.test',
      token: 'hidden',
      remote: 'another/remote',
    })
    try {
      const result = await selected.run(['accounts'])
      expect(result.text).toContain('connection-primary')
      expect(result.text).toContain('(default)')
      expect(result.text).toContain('connection-secondary')
      expect(result.text).not.toContain('private@example.test')
      await expect(
        selected.run(['accounts', '--account', 'connection-secondary']),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    } finally {
      selected.dispose()
    }
  })
})
