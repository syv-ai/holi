import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { startGoogleStandIn } from '../scripts/demo/google'
import type { DemoAccount } from '../scripts/demo/google-fixtures'
import { googleInvite } from '../scripts/demo/google-ics'
import { enterDemoMode } from '../src/main/demo-mode'
import { GoogleApi } from '../src/plugins/google/main/api'
import { createMailInvitationSession } from '../src/plugins/google/main/mail-invitation-session'
import { createMailInvitationStore } from '../src/plugins/google/main/mail-invitation-store'

const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me'
const organizer = { name: 'Organizer', email: 'organizer@example.net' }
const person = { name: 'Demo attendee', email: 'attendee@example.com' }

async function mailbox() {
  const profile = await mkdtemp(join(tmpdir(), 'holi-demo-google-'))
  let server: Awaited<ReturnType<typeof startGoogleStandIn>> | undefined
  onTestFinished(async () => {
    try {
      await server?.close()
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  })
  const account: DemoAccount = {
    ...person,
    sub: 'demo-attendee',
    accessToken: 'offline-demo-token',
    timeZone: 'UTC',
    labels: [],
    contacts: [],
    events: [],
    threads: [
      {
        subject: 'Invitation without a Calendar copy',
        labels: [],
        messages: [
          {
            from: organizer,
            to: [person],
            at: new Date('2026-12-01T09:00:00Z'),
            text: 'Please join the meeting.',
            invitation: googleInvite(
              {
                id: 'meeting',
                iCalUID: 'demo-gmail-only@example.net',
                summary: 'Invitation without a Calendar copy',
                organizer,
                start: new Date('2027-01-04T10:00:00Z'),
                end: new Date('2027-01-04T11:00:00Z'),
              },
              new Date('2026-12-01T09:00:00Z'),
              [person],
            ),
          },
        ],
      },
    ],
  }
  server = await startGoogleStandIn([account])
  const origin = server.origin
  const transport = {
    fetch: (async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin !== origin) throw new Error('Only the owned loopback server is allowed')
      return fetch(input, init)
    }) as typeof fetch,
  }
  enterDemoMode(
    { isPackaged: false, setPath: () => {} },
    { HOLI_DEMO_PROFILE: profile, HOLI_DEMO_GOOGLE: origin },
    transport,
  )
  const api = new GoogleApi({
    accessToken: async () => account.accessToken,
    fetch: transport.fetch,
  })
  return { api, profile, account }
}

it('confirms a Gmail-fallback RSVP and retains confirmation after refresh and reopening', async () => {
  const { api, profile, account } = await mailbox()
  const { threads } = await api.get<{ threads: { id: string }[] }>(`${gmail}/threads`)
  expect(threads).toHaveLength(1)
  const target = {
    api,
    threadId: threads[0]!.id,
    accountSub: account.sub,
    bindingRevision: 'demo-binding',
    email: account.email,
    readCalendarOverrides: async () => ({}),
    assertBinding: () => {},
  }
  let session = createMailInvitationSession(createMailInvitationStore(profile))
  try {
    const before = await session.read(target)
    expect(before.recoveryReason).toBeNull()
    expect(before.invitations).toHaveLength(1)
    const invitation = before.invitations[0]!
    expect(invitation).toMatchObject({ canRespond: true, responsePending: false })
    const result = await session.respond(
      target,
      invitation.identity,
      'accepted',
      invitation.responseTargetKey,
    )
    expect(result).toMatchObject({
      outcome: 'sent',
      channel: 'gmail',
      refreshPending: false,
      invitation: {
        responseStatus: 'accepted',
        sentResponseStatus: 'accepted',
        recordedResponseStatus: null,
        responsePending: false,
      },
    })
    const refreshed = await session.read(target)
    expect(refreshed.invitations).toHaveLength(1)
    expect(refreshed.invitations[0]).toMatchObject({
      responseStatus: 'accepted',
      sentResponseStatus: 'accepted',
      responsePending: false,
    })
    session.closeStore()
    session = createMailInvitationSession(createMailInvitationStore(profile))
    const reopened = await session.read(target)
    expect(reopened.invitations).toHaveLength(1)
    expect(reopened.invitations[0]).toMatchObject({
      responseStatus: 'accepted',
      sentResponseStatus: 'accepted',
      responsePending: false,
    })
  } finally {
    session.closeStore()
  }
})

it.each(['mEsSaGe-Id: <caller@example.net>', null])(
  'reads back sent mail with a supplied case-insensitive Message-ID or a generated one (%j)',
  async (idHeader) => {
    const { api, account } = await mailbox()
    const raw = [
      `From: ${organizer.email}`,
      `To: ${organizer.email}`,
      'Date: Tue, 01 Dec 2026 09:00:00 +0000',
      'Subject: Header preservation',
      ...(idHeader ? [idHeader] : []),
      '',
      'A message sent through the stand-in.',
    ].join('\r\n')
    const sentAfter = Math.floor(Date.now() / 1000) * 1000
    const sent = await api.postJson<{ id: string }>(`${gmail}/messages/send`, {
      raw: Buffer.from(raw).toString('base64url'),
    })
    const readback = await api.get<{ payload: { headers: { name: string; value: string }[] } }>(
      `${gmail}/messages/${sent.id}`,
      { format: 'full' },
    )
    const headers = readback.payload.headers
    const ids = headers.filter(({ name }) => name.toLowerCase() === 'message-id')
    expect(ids).toHaveLength(1)
    if (idHeader) expect(ids[0]!.value).toBe('<caller@example.net>')
    else expect(ids[0]!.value).toMatch(/^<[^<>]+@mail\.gmail\.com>$/)
    expect(headers.find(({ name }) => name.toLowerCase() === 'from')?.value).toContain(
      account.email,
    )
    const sentAt = Date.parse(headers.find(({ name }) => name.toLowerCase() === 'date')!.value)
    expect(sentAt).toBeGreaterThanOrEqual(sentAfter)
    expect(sentAt).toBeLessThanOrEqual(Date.now())
  },
)
