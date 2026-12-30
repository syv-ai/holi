import { describe, expect, it, vi } from 'vitest'
import type { GoogleAccountsManager } from '../main/accounts'
import { GoogleApiError } from '../main/api'
import { holdScheduledOnAccountChange, scheduledMailboxes } from '../main/scheduled-mailbox'
import { ScheduledSendNotDispatched } from '../main/scheduled-send'
import { GoogleSession } from '../main/session'
import type { StoredGoogleAuth } from '../main/token-store'

type Binding = NonNullable<Awaited<ReturnType<GoogleAccountsManager['bindingFor']>>>

function rig(options: { token?: () => Promise<string>; respond?: () => Response } = {}) {
  const world = { current: true, requests: [] as string[] }
  const binding = {
    session: {
      accountSub: 'sub-1',
      getAccessToken: options.token ?? (async () => 'token'),
    },
    revision: 1,
    isCurrent: () => world.current,
  } as unknown as Binding
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    world.requests.push(String(input))
    return options.respond?.() ?? Response.json({ id: 'm-1' })
  }) as unknown as typeof globalThis.fetch
  const mailboxes = scheduledMailboxes({
    accounts: { bindingFor: async (_remote, id) => (id === 'sub-1' ? binding : null) },
    fetch,
  })
  return { world, mailboxes }
}

describe('the mailbox a scheduled send goes out through', () => {
  it('sends the draft after the last check', async () => {
    const { world, mailboxes } = rig()
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    const order: string[] = []
    await mailbox.sendDraft('r1', async () => {
      order.push(`ready after ${world.requests.length}`)
    })
    expect(order).toEqual(['ready after 0'])
    expect(world.requests).toHaveLength(1)
    expect(world.requests[0]).toContain('/drafts/send')
  })

  it('has no mailbox for a connection the vault no longer has', async () => {
    const { mailboxes } = rig()
    expect(await mailboxes('ada/vault', 'sub-2')).toBeNull()
  })

  it('has no mailbox when the binding answers for another account', async () => {
    const mailboxes = scheduledMailboxes({
      accounts: {
        bindingFor: async () =>
          ({
            session: { accountSub: 'sub-9', getAccessToken: async () => 'token' },
            isCurrent: () => true,
          }) as unknown as Binding,
      },
    })
    expect(await mailboxes('ada/vault', 'sub-1')).toBeNull()
  })

  it('says nothing left the machine when the token cannot be had', async () => {
    const { world, mailboxes } = rig({
      token: async () => {
        throw new Error('offline')
      },
    })
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    await expect(mailbox.sendDraft('r1', async () => {})).rejects.toBeInstanceOf(
      ScheduledSendNotDispatched,
    )
    expect(world.requests).toEqual([])
  })

  it('says nothing left the machine when the account stopped being the bound one', async () => {
    const { world, mailboxes } = rig()
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    world.current = false
    await expect(mailbox.sendDraft('r1', async () => {})).rejects.toBeInstanceOf(
      ScheduledSendNotDispatched,
    )
    expect(world.requests).toEqual([])
  })

  it('checks the binding again after a token wait', async () => {
    let release!: (token: string) => void
    const token = new Promise<string>((resolve) => (release = resolve))
    const { world, mailboxes } = rig({ token: () => token })
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    const sending = mailbox.sendDraft('r1', async () => {})
    await Promise.resolve()
    world.current = false
    release('token')

    await expect(sending).rejects.toBeInstanceOf(ScheduledSendNotDispatched)
    expect(world.requests).toEqual([])
  })

  it('does not write the request when the last check stops it', async () => {
    const { world, mailboxes } = rig()
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    const stop = new ScheduledSendNotDispatched('too late')
    await expect(
      mailbox.sendDraft('r1', async () => {
        throw stop
      }),
    ).rejects.toBe(stop)
    expect(world.requests).toEqual([])
  })

  it('does not send if the vault stops during the final check', async () => {
    const { world, mailboxes } = rig()
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    const vault = new AbortController()
    await expect(
      mailbox.sendDraft('r1', async () => vault.abort(), vault.signal),
    ).rejects.toBeInstanceOf(ScheduledSendNotDispatched)
    expect(world.requests).toEqual([])
  })

  it('keeps a scheduled send pending when Google omits its acknowledgement ID', async () => {
    const { world, mailboxes } = rig({ respond: () => Response.json({}) })
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!

    await expect(mailbox.sendDraft('r1', async () => {})).rejects.toMatchObject({
      name: 'GoogleWriteUncertainError',
    })
    expect(world.requests).toHaveLength(1)
  })

  it('passes on what Google answered once the request was written', async () => {
    const { mailboxes } = rig({
      respond: () => Response.json({ error: { message: 'no' } }, { status: 400 }),
    })
    const mailbox = (await mailboxes('ada/vault', 'sub-1'))!
    await expect(mailbox.sendDraft('r1', async () => {})).rejects.toBeInstanceOf(GoogleApiError)
  })
})

describe('stopping the vault a scheduled send belongs to', () => {
  const stop = new Error('vault stopped')
  const never = () => new Promise<never>(() => {})

  async function over(
    session: { getAccessToken(): Promise<string> },
    fetch: typeof globalThis.fetch,
  ) {
    const mailboxes = scheduledMailboxes({
      accounts: {
        bindingFor: async () =>
          ({
            session: { accountSub: 'sub-1', getAccessToken: () => session.getAccessToken() },
            isCurrent: () => true,
          }) as unknown as Binding,
      },
      fetch,
    })
    return (await mailboxes('ada/vault', 'sub-1'))!
  }

  it('gives up on a refresh it shares, and leaves it to the others waiting on it', async () => {
    let auth: StoredGoogleAuth = {
      sub: 'sub-1',
      email: 'ada@syv.ai',
      refreshToken: 'refresh',
      accessToken: 'old',
      expiresAt: 0,
      scopes: [],
    }
    let answer!: (response: Response) => void
    let refreshSignal: AbortSignal | null | undefined
    const refresh = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      refreshSignal = init?.signal
      return new Promise<Response>((resolve) => (answer = resolve))
    })
    const session = new GoogleSession({
      account: {
        read: () => auth,
        generation: () => 0,
        write: async (next) => {
          auth = next
        },
        remove: async () => {},
        expire: async () => {},
      },
      client: () => ({ id: 'client' }),
      fetch: refresh,
    })
    const requests = vi.fn(never)
    const mailbox = await over(session, requests)
    const vault = new AbortController()
    const other = session.getAccessToken()
    const reading = mailbox.readDraft('r1', vault.signal)
    const sending = mailbox.sendDraft('r1', async () => {}, vault.signal)

    vault.abort(stop)
    await expect(reading).rejects.toBe(stop)
    await expect(sending).rejects.toBeInstanceOf(ScheduledSendNotDispatched)
    expect(refreshSignal?.aborted).toBe(false)

    answer(Response.json({ access_token: 'new', expires_in: 3600 }))
    expect(await other).toBe('new')
    expect(auth.accessToken).toBe('new')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(requests).not.toHaveBeenCalled()
  })

  it.each(['the draft', 'an attachment of the draft'])('cancels reading %s', async (part) => {
    const message = {
      id: 'm-1',
      payload: {
        mimeType: 'multipart/mixed',
        parts: [
          { mimeType: 'text/plain', filename: 'plan.txt', body: { attachmentId: 'a-1', size: 4 } },
        ],
      },
    }
    const signals: (AbortSignal | null | undefined)[] = []
    let asked!: () => void
    const waiting = new Promise<void>((resolve) => (asked = resolve))
    const mailbox = await over({ getAccessToken: async () => 'token' }, async (url, init) => {
      if (part !== 'the draft' && !String(url).includes('/attachments/'))
        return Response.json({ id: 'r1', message })
      signals.push(init?.signal)
      asked()
      return never()
    })
    const vault = new AbortController()
    const reading = mailbox.readDraft('r1', vault.signal)
    await waiting

    vault.abort(stop)
    await expect(reading).rejects.toBe(stop)
    expect(signals.map((signal) => signal?.aborted)).toEqual([true])
  })

  it('never aborts a send that has left', async () => {
    let answer!: (response: Response) => void
    let left!: () => void
    const dispatched = new Promise<void>((resolve) => (left = resolve))
    let sendSignal: AbortSignal | null | undefined
    const mailbox = await over({ getAccessToken: async () => 'token' }, (_url, init) => {
      sendSignal = init?.signal
      left()
      return new Promise<Response>((resolve) => (answer = resolve))
    })
    const vault = new AbortController()
    const sending = mailbox.sendDraft('r1', async () => {}, vault.signal)
    await dispatched

    vault.abort(stop)
    expect(sendSignal?.aborted).toBe(false)
    answer(Response.json({ id: 'm-1' }))
    await expect(sending).resolves.toBeUndefined()
    expect(sendSignal?.aborted).toBe(false)
  })
})

describe('an account change', () => {
  it('holds what was scheduled on that connection before the change is done', async () => {
    let changed: ((id: string | null, reason: string) => unknown) | undefined
    const held: string[] = []
    holdScheduledOnAccountChange(
      {
        onChange: ((listener: typeof changed) => {
          changed = listener
          return () => {}
        }) as unknown as GoogleAccountsManager['onChange'],
      },
      {
        holdConnection: async (id) => {
          await Promise.resolve()
          held.push(id)
        },
      },
      () => {},
    )
    await changed!('sub-1', 'removed')
    expect(held).toEqual(['sub-1'])
  })
})
