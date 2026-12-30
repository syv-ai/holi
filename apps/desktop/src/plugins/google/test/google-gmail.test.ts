import { describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import { openGoogleCache } from '../main/cache'
import { createGoogleData } from '../main/data'
import {
  bodyHtmlOf,
  bodyTextOf,
  fetchMailCounts,
  htmlToText,
  listThreads,
  summarizeThreadMetadata,
  messageUrl,
  readThread,
  setThreadRead,
  setThreadStarred,
  archiveThread,
  trashThread,
  unarchiveThread,
  untrashThread,
  fetchCategoryUnread,
  fetchCategoryCounts,
  textOnly,
  sendMessage,
  createDraft,
  replyToThread,
  sendInThread,
  saveDraft,
  sendDraft,
  deleteDraft,
  listDrafts,
  readDraft,
  listSendAs,
  fetchAttachment,
  fetchMessageAttachments,
} from '../main/gmail'
import { buildRfc822, toBase64Url } from '../main/mime'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

function header(name: string, value: string) {
  return { name, value }
}

interface RawLabel {
  id: string
  name: string
  type: string
}

function queryParam(url: string): string {
  return new URL(url).searchParams.get('q') ?? ''
}

function gmail(
  list: { id: string }[],
  threads: Record<string, unknown>,
  labels: RawLabel[] = [],
  nextPageToken?: string,
  invites: { id: string }[] = [],
  messageData: Record<string, unknown> = {},
) {
  const seen: string[] = []
  const fetchImpl = vi.fn(async (url: string) => {
    seen.push(url)
    const path = new URL(url).pathname
    const isIcs = queryParam(url).includes('filename:ics')
    let body = path.includes('/attachments/')
      ? { data: 'AAEC' }
      : path.endsWith('/labels')
        ? { labels }
        : path.endsWith('/threads')
          ? isIcs
            ? { threads: invites }
            : { threads: list, nextPageToken }
          : path.includes('/messages/')
            ? (messageData[path.split('/').pop()!] ??
              Object.values(threads)
                .flatMap((thread) => (thread as { messages?: unknown[] }).messages ?? [])
                .find((message) => (message as { id?: string }).id === path.split('/').pop()) ??
              {})
            : (threads[path.split('/').pop()!] ?? {})
    if (path.includes('/messages/') && new URL(url).searchParams.get('format') === 'metadata') {
      const message = body as Record<string, unknown>
      const payload = message.payload as Record<string, unknown> | undefined
      body = {
        ...message,
        ...(payload === undefined
          ? {}
          : { payload: { ...payload, parts: undefined, body: undefined } }),
      }
    }
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }) as unknown as typeof globalThis.fetch

  return { api: new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }), seen }
}

describe('messageUrl', () => {
  it('searches by rfc822msgid, so the link survives a multi-account login', () => {
    const url = messageUrl('<abc@syv.ai>', 'thread-1')

    expect(url).toContain('#search/')
    expect(decodeURIComponent(url)).toContain('rfc822msgid:abc@syv.ai')
    expect(decodeURIComponent(url)).not.toContain('<')
  })

  it('falls back to the thread id when a message has no Message-ID', () => {
    expect(messageUrl(null, 'thread-1')).toContain('#all/thread-1')
  })
})

describe('bodyTextOf', () => {
  it('prefers text/plain', () => {
    const body = bodyTextOf({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: b64('the plain one') } },
        { mimeType: 'text/html', body: { data: b64('<p>the html one</p>') } },
      ],
    })

    expect(body).toBe('the plain one')
  })

  it('decodes base64url — a body containing - or _ must not corrupt', () => {
    const text = 'subject ?? >>> ~~~ ???'
    const body = bodyTextOf({ mimeType: 'text/plain', body: { data: b64(text) } })

    expect(body).toBe(text)
  })

  it('falls back to html, converted to text', () => {
    const body = bodyTextOf({
      mimeType: 'multipart/alternative',
      parts: [{ mimeType: 'text/html', body: { data: b64('<p>hello</p><p>world</p>') } }],
    })

    expect(body).toBe('hello\n\nworld')
  })

  it('finds the body in a nested multipart tree', () => {
    const body = bodyTextOf({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'multipart/alternative',
          parts: [{ mimeType: 'text/plain', body: { data: b64('nested') } }],
        },
      ],
    })

    expect(body).toBe('nested')
  })

  it('never mistakes an attachment for the message body', () => {
    const body = bodyTextOf({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', filename: 'notes.txt', body: { data: b64('ATTACHED FILE') } },
        { mimeType: 'text/plain', body: { data: b64('the actual message') } },
      ],
    })

    expect(body).toBe('the actual message')
  })

  it('reads a single-part message whose body sits on the payload', () => {
    expect(bodyTextOf({ mimeType: 'text/plain', body: { data: b64('just this') } })).toBe(
      'just this',
    )
  })
})

describe('bodyHtmlOf', () => {
  it('returns the html part verbatim — sanitizing is the renderer’s job', () => {
    const html = bodyHtmlOf({
      mimeType: 'multipart/alternative',
      parts: [
        { mimeType: 'text/plain', body: { data: b64('the plain one') } },
        { mimeType: 'text/html', body: { data: b64('<p style="color:red">the html one</p>') } },
      ],
    })

    expect(html).toBe('<p style="color:red">the html one</p>')
  })

  it('is null when the message has no html part at all', () => {
    expect(bodyHtmlOf({ mimeType: 'text/plain', body: { data: b64('just text') } })).toBeNull()
  })

  it('reads a single-part html message whose body sits on the payload', () => {
    const html = bodyHtmlOf({ mimeType: 'text/html', body: { data: b64('<p>hi</p>') } })

    expect(html).toBe('<p>hi</p>')
  })

  it('never mistakes an html attachment for the message body', () => {
    const html = bodyHtmlOf({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/html', filename: 'report.html', body: { data: b64('<p>ATTACHED</p>') } },
      ],
    })

    expect(html).toBeNull()
  })
})

describe('htmlToText', () => {
  it('drops script and style content entirely rather than flattening it', () => {
    const text = htmlToText('<style>.a{color:red}</style><script>alert(1)</script><p>hi</p>')

    expect(text).toBe('hi')
    expect(text).not.toContain('alert')
    expect(text).not.toContain('color:red')
  })

  it('turns breaks and blocks into newlines, and collapses the runs', () => {
    expect(htmlToText('<p>a</p><br><br><br><p>b</p>')).toBe('a\n\nb')
  })

  it('decodes the entities that otherwise read as noise', () => {
    expect(htmlToText('<p>Tom &amp; Jerry &lt;3 &quot;x&quot;&nbsp;y</p>')).toBe(
      'Tom & Jerry <3 "x" y',
    )
  })

  it.each([
    ['beyond what exists', '&#9999999999;', '\ufffd'],
    ['one past the last', '&#1114112;', '\ufffd'],
    ['the last', '&#1114111;', '\u{10ffff}'],
    ['too long for a number', `&#${'9'.repeat(400)};`, '\ufffd'],
    ['zero', '&#0;', '\ufffd'],
    ['half a surrogate pair', '&#55357;', '\ufffd'],
    ['from Windows-1252', '&#146;', '\u2019'],
    ['an ordinary one', '&#128512;', '\u{1f600}'],
  ])('reads a character code as a browser does: %s', (_, code, character) => {
    expect(htmlToText(`<p>a${code}b</p>`)).toBe(`a${character}b`)
  })

  it('decodes hexadecimal and named references once without consuming incomplete names', () => {
    expect(htmlToText('<p>It&#x27;s caf&eacute; time &mdash; &amp;lt; &copycat</p>')).toBe(
      "It's café time — &lt; &copycat",
    )
  })

  it('strips tags without executing anything — it is a formatter, not a sanitizer', () => {
    expect(htmlToText('<img src=x onerror=alert(1)><b>bold</b>')).toBe('bold')
  })

  it.each(['a <b and the rest', 'a <li and the rest', 'a <!-- and the rest'])(
    'keeps the text after a tag that is never closed: %s',
    (html) => {
      expect(htmlToText(html)).toBe(html)
    },
  )
})

describe('listThreads', () => {
  it('returns a usable partial Mail page through cached delta and retry', async () => {
    let oversized = false
    let outsideFirstPage = false
    let metadataStatus = 200
    let mailboxStatus = 200
    let malformedMetadata: object | null | undefined
    const healthy = {
      id: 'healthy',
      messages: [
        {
          id: 'm-healthy',
          internalDate: '1000',
          labelIds: ['INBOX', 'Label_12'],
          payload: {
            mimeType: 'text/calendar',
            headers: [
              header('From', 'host@example.com'),
              header('To', 'alias@example.com'),
              header('Subject', 'Planning meeting'),
              header('Content-Type', 'text/calendar; method=REQUEST'),
            ],
          },
        },
      ],
    }
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (init?.method && init.method !== 'GET') throw new Error('Mail list only reads')
      const path = url.pathname
      if (path.endsWith('/settings/sendAs'))
        return Response.json({ sendAs: [{ sendAsEmail: 'alias@example.com' }] })
      if (path.endsWith('/labels'))
        return Response.json({ labels: [{ id: 'Label_12', name: 'Work', type: 'user' }] })
      if (path.endsWith('/history') && url.searchParams.get('startHistoryId') === '10' && oversized)
        return Response.json({
          historyId: '20',
          history: [{ messagesAdded: [{ message: { threadId: 'oversized' } }] }],
        })
      if (path.endsWith('/history')) return Response.json({ historyId: oversized ? '20' : '10' })
      if (path.endsWith('/profile')) return Response.json({ historyId: oversized ? '20' : '10' })
      if (path.endsWith('/threads')) {
        if (mailboxStatus !== 200) return Response.json({}, { status: mailboxStatus })
        return Response.json(
          url.searchParams.get('q')?.includes('filename:ics')
            ? { threads: [{ id: 'healthy' }] }
            : url.searchParams.get('pageToken') === 'next-page'
              ? { threads: metadataStatus === 404 ? [] : [{ id: 'oversized' }] }
              : {
                  threads: outsideFirstPage
                    ? [{ id: 'healthy' }]
                    : [{ id: 'oversized' }, { id: 'healthy' }],
                  nextPageToken: 'next-page',
                },
        )
      }
      if (url.searchParams.get('format') === 'metadata') {
        if (path.endsWith('/threads/healthy')) return Response.json(healthy)
        if (path.endsWith('/threads/oversized')) {
          if (metadataStatus !== 200)
            return Response.json(
              metadataStatus === 403
                ? { error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }
                : {},
              { status: metadataStatus },
            )
          if (malformedMetadata !== undefined) return Response.json(malformedMetadata)
          const message = {
            id: 'm-other',
            internalDate: '2000',
            labelIds: ['INBOX'],
            payload: { mimeType: 'text/plain', headers: [header('Subject', 'Other thread')] },
          }
          return Response.json({
            id: 'oversized',
            messages: oversized
              ? Array.from({ length: 2049 }, (_, i) => ({ ...message, id: `m-${i}` }))
              : [message],
          })
        }
      }
      throw new Error(`Unexpected Google read: ${url}`)
    }
    const cache = openGoogleCache(':memory:')
    try {
      const data = createGoogleData({
        api: () => new GoogleApi({ accessToken: async () => 'at', fetch }),
        cache,
      })
      const options = { mailbox: 'inbox' as const }
      expect((await data.threads(options)).threads.map(({ id }) => id)).toEqual([
        'oversized',
        'healthy',
      ])
      oversized = true
      const partial = {
        unreadableThreadIds: ['oversized'],
        threads: [
          {
            id: 'healthy',
            subject: 'Planning meeting',
            labels: ['Work'],
            addressedAs: 'to',
            hasInvite: true,
          },
        ],
      }
      expect(await data.threads(options)).toMatchObject(partial)
      outsideFirstPage = true
      expect(await data.threads(options, { refresh: true })).toMatchObject({
        ...partial,
        nextPageToken: 'next-page',
      })
      for (const response of [{}, null, { id: 'oversized', messages: [] }, healthy]) {
        malformedMetadata = response
        expect(await data.threads(options, { refresh: true })).toMatchObject({
          ...partial,
          nextPageToken: 'next-page',
        })
      }
      malformedMetadata = undefined
      metadataStatus = 503
      const transient = await data.threads(options, { refresh: true })
      expect(transient).toMatchObject({ ...partial, nextPageToken: 'next-page' })
      expect(transient).not.toHaveProperty('notFoundThreadIds')
      metadataStatus = 403
      await expect(data.threads(options, { refresh: true })).rejects.toMatchObject({
        code: 'scope',
      })
      metadataStatus = 200
      mailboxStatus = 503
      await expect(data.threads(options, { refresh: true })).rejects.toMatchObject({ status: 503 })
      mailboxStatus = 200
      oversized = false
      const recovered = await data.threads(options, { refresh: true })
      expect(recovered).toMatchObject({ threads: partial.threads, nextPageToken: 'next-page' })
      expect(recovered).not.toHaveProperty('unreadableThreadIds')
      const continuation = { ...options, pageToken: recovered.nextPageToken! }
      expect(await data.threads(continuation)).toMatchObject({
        threads: [{ id: 'oversized', subject: 'Other thread' }],
        nextPageToken: null,
      })

      oversized = true
      expect(await data.threads(continuation)).toMatchObject({
        threads: [],
        unreadableThreadIds: ['oversized'],
      })
      metadataStatus = 404
      const removed = await data.threads(options, { refresh: true })
      expect(removed).toMatchObject({
        threads: partial.threads,
        nextPageToken: 'next-page',
        notFoundThreadIds: ['oversized'],
      })
      expect(removed).not.toHaveProperty('unreadableThreadIds')
      expect(await data.threads(options, { refresh: true })).not.toHaveProperty('notFoundThreadIds')
    } finally {
      cache.close()
    }
  })

  it.each([
    ['new incoming after a reply', ['INBOX'], ['SENT'], ['INBOX'], true, false],
    ['draft after incoming', ['INBOX'], ['DRAFT'], undefined, true, false],
    ['draft after sent reply', ['INBOX'], ['SENT'], ['DRAFT'], false, true],
    ['sent-only', ['SENT'], undefined, ['DRAFT'], false, true],
  ])(
    'classifies %s from real message order',
    async (_name, firstLabels, secondLabels, thirdLabels, expectedNeedsReply, expectedAnswered) => {
      const messages = [firstLabels, secondLabels, thirdLabels].flatMap((labels, index) =>
        labels === undefined
          ? []
          : [
              {
                id: `m${index}`,
                internalDate: String(index + 1),
                labelIds: labels,
                payload: { headers: [header('To', 'me@example.com')] },
              },
            ],
      )
      const { api } = gmail([{ id: 't' }], { t: { id: 't', messages } })
      const result = (await listThreads(api, {}, ['me@example.com'])).threads[0]!
      expect(result.needsReply).toBe(expectedNeedsReply)
      expect(result.answered).toBe(expectedAnswered)
    },
  )

  it('recognizes nested calendar invitations from a headers-only probe of the latest incoming message', async () => {
    const invitation = {
      id: 'invite-message',
      internalDate: '1000',
      labelIds: ['INBOX'],
      payload: {
        mimeType: 'multipart/mixed',
        headers: [header('Content-Type', 'multipart/mixed; boundary="invite"')],
        parts: [
          {
            mimeType: 'multipart/alternative',
            parts: [
              { mimeType: 'text/plain' },
              {
                mimeType: 'text/calendar',
                headers: [header('Content-Type', 'text/calendar; method=REQUEST')],
              },
            ],
          },
        ],
      },
    }
    const metadataInvitation = {
      ...invitation,
      payload: {
        mimeType: 'multipart/mixed',
        headers: [header('Content-Type', 'multipart/mixed; boundary="invite"')],
      },
    }
    const humanFollowup = {
      id: 'human-followup',
      internalDate: '2000',
      labelIds: ['INBOX'],
      payload: {
        mimeType: 'text/plain',
        headers: [header('Content-Type', 'text/plain; charset=UTF-8')],
        body: { data: b64('Thanks, I will attend.') },
      },
    }
    const { api, seen } = gmail(
      [{ id: 'invitation' }, { id: 'followup' }],
      {
        invitation: { id: 'invitation', messages: [metadataInvitation] },
        followup: { id: 'followup', messages: [metadataInvitation, humanFollowup] },
      },
      [],
      undefined,
      [],
      { 'invite-message': { ...invitation, threadId: 'invitation' } },
    )
    const result = await listThreads(api)

    expect(result.threads.map((thread) => thread.automated)).toEqual([true, false])
    expect(seen.some((url) => new URL(url).pathname.endsWith('/messages/invite-message'))).toBe(
      true,
    )
    expect(seen.some((url) => new URL(url).pathname.endsWith('/messages/human-followup'))).toBe(
      false,
    )
    const mimeProbe = seen
      .map((value) => new URL(value))
      .find((url) => url.pathname.endsWith('/messages/invite-message'))
    expect(mimeProbe?.searchParams.get('format')).toBe('full')
    expect(mimeProbe?.searchParams.get('fields')).toMatch(/^id,threadId,payload\(/)
    expect(mimeProbe?.searchParams.get('fields')).not.toMatch(/body|data|attachmentId/i)
  })

  it.each([
    ['(forwarded (original)) message/rfc822; name="meeting (copy).eml"', false],
    ['(unclosed message/rfc822', true],
  ] as const)(
    'does not promote calendar mail inside a forward in a headers-only probe (%s)',
    async (declaration, unknown) => {
      const id = 'incoming'
      const root = { mimeType: 'multipart/mixed', headers: [header('To', 'me@example.com')] }
      const { api } = gmail(
        [{ id: 't' }],
        { t: { id: 't', messages: [{ id, threadId: 't', labelIds: ['INBOX'], payload: root }] } },
        [],
        undefined,
        [],
        {
          [id]: {
            id,
            threadId: 't',
            payload: {
              ...root,
              parts: [
                {
                  mimeType: 'application/octet-stream',
                  headers: [header('Content-Type', declaration)],
                  parts: [
                    {
                      mimeType: 'multipart/mixed',
                      parts: [
                        { mimeType: 'text/calendar; method=REQUEST' },
                        { mimeType: 'text/calendar; method=CANCEL' },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      )
      expect((await listThreads(api)).threads[0]).toMatchObject({
        automated: false,
        automationUnknown: unknown,
      })
    },
  )

  it.each([
    ['another-message', 'one-thread'],
    [undefined, 'one-thread'],
    ['requested-message', 'another-thread'],
    ['requested-message', 'one-thread'],
  ])(
    'probes a commented multipart wrapper and checks both returned IDs (%s, %s)',
    async (returnedId, returnedThread) => {
      const threadId = 'one-thread'
      const id = 'requested-message'
      const payload = {
        mimeType: 'application/octet-stream',
        headers: [
          header('To', 'me@example.com'),
          header('Content-Type', '(outer (comment)) multipart (type) / mixed; boundary="invite"'),
        ],
      }
      const { api, seen } = gmail(
        [{ id: threadId }],
        {
          [threadId]: {
            id: threadId,
            messages: [
              {
                id,
                threadId,
                labelIds: ['INBOX'],
                payload,
              },
            ],
          },
        },
        [],
        undefined,
        [],
        {
          [id]: {
            id: returnedId,
            threadId: returnedThread,
            payload: {
              ...payload,
              parts: [{ mimeType: 'text/calendar; method=REQUEST' }],
            },
          },
        },
      )
      const exact = returnedId === id && returnedThread === threadId
      expect((await listThreads(api, {}, ['me@example.com'])).threads).toMatchObject([
        {
          id: threadId,
          hasInvite: exact,
          automated: exact,
          automationUnknown: !exact,
          needsReply: true,
        },
      ])
      const messageReads = seen
        .map((input) => new URL(input))
        .filter((url) => url.pathname.includes('/messages/'))
      expect(messageReads).toHaveLength(1)
      expect(messageReads[0]?.pathname).toMatch(new RegExp(`/messages/${id}$`))
      const fields = messageReads[0]?.searchParams.get('fields')
      expect(fields).toMatch(/^id,threadId,payload\(/)
      expect(fields).not.toMatch(/body|data|attachmentId/i)
      const cache = openGoogleCache(':memory:')
      try {
        const data = createGoogleData({ api: () => api, cache })
        expect((await data.threads({ needsReply: true })).threads.map(({ id }) => id)).toEqual(
          exact ? [] : [threadId],
        )
      } finally {
        cache.close()
      }
    },
  )

  it.each(['depth', 'header count', 'header bytes'])(
    'reports exhausted MIME invitation evidence as unknown (%s)',
    async (limit) => {
      const calendar = {
        mimeType: 'text/calendar',
        headers: [header('Content-Type', 'text/calendar; method=REQUEST')],
      }
      let nested: Record<string, unknown> = { mimeType: 'multipart/mixed', parts: [calendar] }
      if (limit === 'depth') {
        for (let depth = 0; depth < 9; depth += 1) {
          nested = {
            mimeType: 'multipart/mixed',
            parts: depth === 8 ? [calendar, nested] : [nested],
          }
        }
      } else {
        const headers =
          limit === 'header count'
            ? Array.from({ length: 200 }, () => header('X-Header', 'value'))
            : [header('X-Large', 'x'.repeat(64 * 1024))]
        nested.parts = [calendar, { mimeType: 'text/plain', headers }]
      }
      const { api } = gmail(
        [{ id: 'nested-thread' }],
        {
          'nested-thread': {
            id: 'nested-thread',
            messages: [
              {
                id: 'nested-message',
                internalDate: '1000',
                labelIds: ['INBOX'],
                payload: { mimeType: 'multipart/mixed' },
              },
            ],
          },
        },
        [],
        undefined,
        [],
        {
          'nested-message': {
            id: 'nested-message',
            threadId: 'nested-thread',
            payload: nested,
          },
        },
      )

      expect((await listThreads(api)).threads[0]).toMatchObject({
        automated: false,
        automationUnknown: true,
      })
    },
  )

  it('omits a vanished MIME probe per thread without losing the page or continuation', async () => {
    const incoming = (id: string, threadId: string) => ({
      id,
      threadId,
      internalDate: id === 'gone-message' ? '1000' : '2000',
      labelIds: ['INBOX'],
      payload: {
        mimeType: 'multipart/mixed',
        headers: [header('Content-Type', 'multipart/mixed')],
      },
    })
    const list = [{ id: 'gone-thread' }, { id: 'live-thread' }]
    const seen: string[] = []
    const fetchImpl = vi.fn(async (input: string) => {
      seen.push(input)
      const url = new URL(input)
      const path = url.pathname
      const messageId = path.split('/').pop()
      if (path.endsWith('/labels')) return Response.json({ labels: [] })
      if (path.endsWith('/threads')) {
        return Response.json(
          url.searchParams.get('q')?.includes('filename:ics')
            ? { threads: [] }
            : { threads: list, nextPageToken: 'continue' },
        )
      }
      if (path.endsWith('/messages/gone-message')) {
        return new Response('{}', { status: 404 })
      }
      if (path.endsWith('/messages/live-message')) {
        return Response.json({
          id: messageId,
          threadId: 'live-thread',
          payload: {
            mimeType: 'multipart/mixed',
            parts: [
              {
                mimeType: 'text/calendar',
                headers: [header('Content-Type', 'text/calendar; method=REQUEST')],
              },
            ],
          },
        })
      }
      const threadId = path.split('/').pop()!
      const message =
        threadId === 'gone-thread'
          ? incoming('gone-message', threadId)
          : incoming('live-message', threadId)
      return Response.json({ id: threadId, messages: [message] })
    }) as unknown as typeof globalThis.fetch
    const api = new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl })

    const page = await listThreads(api)

    expect(
      page.threads.map(({ id, automated, automationUnknown }) => ({
        id,
        automated,
        automationUnknown,
      })),
    ).toEqual([
      { id: 'gone-thread', automated: false, automationUnknown: true },
      { id: 'live-thread', automated: true, automationUnknown: false },
    ])
    expect(page.nextPageToken).toBe('continue')
  })

  it('keeps recipient identity explicitly unknown when send-as addresses are unavailable', async () => {
    const { api } = gmail([{ id: 't' }], {
      t: {
        id: 't',
        messages: [
          {
            id: 'in',
            internalDate: '1',
            labelIds: ['INBOX'],
            payload: { headers: [header('To', 'me@example.com')] },
          },
        ],
      },
    })
    expect((await listThreads(api)).threads[0]).toMatchObject({
      addressedAs: 'unknown',
      needsReply: true,
    })
  })

  it('summarizes replies and latest incoming recipient and automation facts', async () => {
    const messages = [
      {
        id: 'in',
        internalDate: '1000',
        labelIds: ['INBOX'],
        payload: { headers: [header('To', 'Ada <ada@example.com>')] },
      },
      { id: 'sent', internalDate: '2000', labelIds: ['SENT'], payload: { headers: [] } },
      {
        id: 'followup',
        internalDate: '3000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            header('Cc', 'ADA@example.com'),
            header('Auto-Submitted', 'auto-replied'),
            header('List-Id', 'list.example'),
          ],
        },
      },
    ]
    const { api } = gmail([{ id: 't1' }], { t1: { id: 't1', messages } })
    const summary = (await listThreads(api, {}, ['ada@example.com'])).threads[0]!

    expect(summary).toMatchObject({
      replied: true,
      lastReplyAt: new Date(2000).toISOString(),
      addressedAs: 'cc',
      automated: true,
      answered: false,
      needsReply: true,
    })
  })

  it.each([
    ['comment after bare mailbox', 'ada@example.com (Ada Holm)', 'to'],
    ['group mailbox', 'team: Ada <ada@example.com>;', 'to'],
    ['escaped quoted display name', '"Ada \\\"A\\\" Holm" <ada@example.com>', 'to'],
    ['colon in quoted display name', '"Support: Ada" <ada@example.com>', 'to'],
    ['escaped comma in quoted display name', '"Ada \\\\, Holm" <ada@example.com>', 'to'],
    ['To wins over Cc', 'ada@example.com', 'to'],
  ])('extracts RFC mailbox addresses (%s)', async (_name, to, expected) => {
    const { api } = gmail([{ id: 'address' }], {
      address: {
        id: 'address',
        messages: [
          {
            id: 'incoming',
            internalDate: '1000',
            labelIds: ['INBOX'],
            payload: { headers: [header('To', to), header('Cc', 'ada@example.com')] },
          },
        ],
      },
    })
    expect((await listThreads(api, {}, ['ada@example.com'])).threads[0]!.addressedAs).toBe(expected)
  })

  it('does not treat drafts as incoming messages or replies', async () => {
    const ownDraft = {
      id: 'd',
      internalDate: '2000',
      labelIds: ['DRAFT'],
      payload: { headers: [] },
    }
    const sentOnly = { id: 's', internalDate: '1000', labelIds: ['SENT'], payload: { headers: [] } }
    const { api } = gmail([{ id: 't1' }], { t1: { id: 't1', messages: [sentOnly, ownDraft] } })
    const summary = (await listThreads(api, {}, ['me@example.com'])).threads[0]!
    expect(summary).toMatchObject({
      answered: true,
      replied: false,
      lastReplyAt: null,
      addressedAs: null,
      automated: false,
      needsReply: false,
    })
  })

  it.each([
    ['empty Auto-Submitted', [header('Auto-Submitted', '')]],
    ['invalid Auto-Submitted', [header('Auto-Submitted', 'no; parameter')]],
    ['empty list headers', [header('List-Unsubscribe', ' '), header('List-Id', '')]],
    ['invalid list id', [header('List-Id', 'example.com')]],
    ['calendar subtype lookalike', [header('Content-Type', 'text/calendar-bogus; method=REQUEST')]],
    [
      'plain content with calendar mention',
      [header('Content-Type', 'text/plain; name=text/calendar')],
    ],
    ['calendar publish', [header('Content-Type', 'text/calendar; method=PUBLISH')]],
  ])('does not infer automation from %s', async (_name, headers) => {
    const { api } = gmail([{ id: 't1' }], {
      t1: {
        id: 't1',
        messages: [{ id: 'in', internalDate: '1000', labelIds: ['INBOX'], payload: { headers } }],
      },
    })
    expect((await listThreads(api, {}, ['me@example.com'])).threads[0]!.automated).toBe(false)
  })

  const automationFor = async (headers: { name: string; value: string }[]) => {
    const { api } = gmail([{ id: 'fact' }], {
      fact: {
        id: 'fact',
        messages: [
          { id: 'incoming', internalDate: '1000', labelIds: ['INBOX'], payload: { headers } },
        ],
      },
    })
    return (await listThreads(api, {}, ['me@example.com'])).threads[0]!.automated
  }

  it.each([
    ['bare qualified', '<list.example.org>', true],
    ['descriptive', 'Project discussion <project.example.org>', true],
    ['commented', '(project discussion) <project.example.org>', true],
    ['unqualified', '<not-an-id>', false],
    ['email-shaped', '<team@example.org>', false],
    ['empty segment', '<project..example.org>', false],
  ])('validates list ids (%s)', async (_name, listId, expected) => {
    expect(await automationFor([header('List-Id', listId)])).toBe(expected)
  })

  it.each([
    ['actual quoted method', 'text/calendar; method="REQUEST"', true],
    [
      'fake method in quoted filename',
      'text/calendar; name="calendar; method=REQUEST; other.ics"; method=PUBLISH',
      false,
    ],
    ['quoted semicolon and escaped quote', 'text/calendar; name="a; \\\"b"; method="REPLY"', true],
    ['unmatched quote', 'text/calendar; method="REQUEST', false],
    ['missing equals', 'text/calendar; method', false],
    ['malformed unrelated parameter', 'text/calendar; method=REQUEST; !!!', false],
    ['duplicate method', 'text/calendar; method=REQUEST; method=CANCEL', false],
  ])('parses complete calendar parameters (%s)', async (_name, contentType, expected) => {
    expect(await automationFor([header('Content-Type', contentType)])).toBe(expected)
  })

  it.each([
    ['valid generated token with parameter', 'Auto-Generated; type=vacation', true],
    ['valid replied token with quoted semicolon', 'auto-replied; note="x;y"', true],
    ['invalid punctuation token', 'auto-replied!!!', false],
    ['malformed parameter syntax', 'auto-replied; !!!', false],
    ['missing parameter value', 'auto-replied; type=', false],
    ['unterminated parameter quote', 'auto-replied; note="oops', false],
  ])('parses complete Auto-Submitted parameters (%s)', async (_name, value, expected) => {
    expect(await automationFor([header('Auto-Submitted', value)])).toBe(expected)
  })

  it.each([
    ['valid HTTP', '<https://example.org/unsubscribe>', true],
    ['malformed HTTP', '<http://[>', false],
    ['malformed mailto', '<mailto:not-an-address>', false],
  ])('validates List-Unsubscribe URI (%s)', async (_name, value, expected) => {
    expect(await automationFor([header('List-Unsubscribe', value)])).toBe(expected)
  })

  it.each([
    ['uppercase scheme', '<HTTPS://EXAMPLE.ORG/unsubscribe>', 'HTTPS://EXAMPLE.ORG/unsubscribe'],
    ['legacy malformed URL', '<http://[>', 'http://['],
  ])('preserves the existing unsubscribe URL (%s)', async (_name, value, expected) => {
    const { api } = gmail([{ id: 'legacy' }], {
      legacy: {
        id: 'legacy',
        messages: [
          {
            id: 'incoming',
            internalDate: '1000',
            labelIds: ['INBOX'],
            payload: { headers: [header('List-Unsubscribe', value)] },
          },
        ],
      },
    })
    expect((await listThreads(api, {}, ['me@example.com'])).threads[0]!.unsubscribeUrl).toBe(
      expected,
    )
  })

  const thread = {
    id: 't1',
    messages: [
      {
        id: 'm1',
        internalDate: '1000000000000',
        labelIds: ['INBOX'],
        payload: {
          headers: [
            header('Subject', 'Q2 budget'),
            header('From', '"Ada Holm" <ada@syv.ai>'),
            header('Message-ID', '<first@syv.ai>'),
          ],
        },
      },
      {
        id: 'm2',
        internalDate: '1000000060000',
        labelIds: ['INBOX', 'UNREAD'],
        snippet: 'sounds good',
        payload: {
          headers: [header('Subject', 'Re: Q2 budget'), header('From', 'someone@else.com')],
        },
      },
    ],
  }

  it('defaults to the inbox and passes a query through verbatim', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api)
    expect(new URL(seen[0]!).searchParams.get('q')).toBe('')
    expect(new URL(seen[0]!).searchParams.getAll('labelIds')).toEqual(['INBOX'])

    const second = gmail([{ id: 't1' }], { t1: thread })
    await listThreads(second.api, { query: 'from:x is:unread' })
    expect(new URL(second.seen[0]!).searchParams.get('q')).toBe('from:x is:unread')
  })

  it('marks the threads holding a calendar invite, and only those', async () => {
    const second = { ...thread, id: 't2' }
    const { api } = gmail([{ id: 't1' }, { id: 't2' }], { t1: thread, t2: second }, [], undefined, [
      { id: 't2' },
    ])

    const page = await listThreads(api)

    expect(page.threads.map((t) => [t.id, t.hasInvite])).toEqual([
      ['t1', false],
      ['t2', true],
    ])
  })

  it('asks one scoped question about invites, without inflating the per-thread fetch', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread }, [], undefined, [{ id: 't1' }])

    await listThreads(api)

    const lists = seen.filter((u) => new URL(u).pathname.endsWith('/threads'))
    expect(lists).toHaveLength(2)
    expect(queryParam(lists[1]!)).toContain('filename:ics')
    const gets = seen.filter((u) => /\/threads\/t1$/.test(new URL(u).pathname))
    expect(gets).toHaveLength(1)
    expect(new URL(gets[0]!).searchParams.get('format')).toBe('metadata')
  })

  it('bounds the invite question to the dates of the threads it is intersecting', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread }, [], undefined, [{ id: 't1' }])

    await listThreads(api)

    const q = queryParam(seen.filter((u) => new URL(u).pathname.endsWith('/threads'))[1]!)
    const after = Number(/after:(\d+)/.exec(q)![1])
    const before = Number(/before:(\d+)/.exec(q)![1])
    expect(after).toBeLessThan(1000000000)
    expect(before).toBeGreaterThan(1000000060)
  })

  it('asks nothing about invites when there is nothing to intersect', async () => {
    const { api, seen } = gmail([], {})

    const page = await listThreads(api)

    expect(page.threads).toEqual([])
    expect(seen.filter((u) => new URL(u).pathname.endsWith('/threads'))).toHaveLength(1)
  })

  it('takes the subject from the first message and the sender from the last', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: thread })

    const [summary] = (await listThreads(api)).threads

    expect(summary!.subject).toBe('Q2 budget')
    expect(summary!.from).toEqual({ name: 'someone@else.com', email: 'someone@else.com' })
    expect(summary!.date).toBe(new Date(1_000_000_060_000).toISOString())
    expect(summary!.messageCount).toBe(2)
  })

  it('marks a thread unread when any message in it is', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: thread })
    expect((await listThreads(api)).threads[0]!.unread).toBe(true)
  })

  it('marks a thread answered when the last message is one the user sent', async () => {
    const answered = {
      id: 't1',
      messages: [
        { id: 'm1', internalDate: '1000', labelIds: ['INBOX'], payload: { headers: [] } },
        { id: 'm2', internalDate: '2000', labelIds: ['SENT'], payload: { headers: [] } },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: answered })

    expect((await listThreads(api)).threads[0]!.answered).toBe(true)
  })

  it('is not answered when they wrote back after the user’s reply', async () => {
    const theirTurn = {
      id: 't1',
      messages: [
        { id: 'm1', internalDate: '1000', labelIds: ['SENT'], payload: { headers: [] } },
        { id: 'm2', internalDate: '2000', labelIds: ['INBOX'], payload: { headers: [] } },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: theirTurn })

    expect((await listThreads(api)).threads[0]!.answered).toBe(false)
  })

  it('builds the permalink from the first message’s Message-ID', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: thread })
    expect(decodeURIComponent((await listThreads(api)).threads[0]!.webUrl)).toContain(
      'rfc822msgid:first@syv.ai',
    )
  })

  it('requests metadata, not full — a list must not download every body', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api)

    const get = seen.find((u) => u.includes('/threads/t1'))!
    expect(new URL(get).searchParams.get('format')).toBe('metadata')
  })

  it('marks a starred thread', async () => {
    const starred = {
      id: 't1',
      messages: [
        { id: 'm1', internalDate: '1000', labelIds: ['INBOX'], payload: { headers: [] } },
        {
          id: 'm2',
          internalDate: '2000',
          labelIds: ['INBOX', 'STARRED'],
          payload: { headers: [] },
        },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: starred })

    expect((await listThreads(api)).threads[0]!.starred).toBe(true)
  })

  it('marks an important thread', async () => {
    const important = {
      id: 't1',
      messages: [
        {
          id: 'm1',
          internalDate: '1000',
          labelIds: ['INBOX', 'IMPORTANT'],
          payload: { headers: [] },
        },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: important })

    expect((await listThreads(api)).threads[0]!.important).toBe(true)
  })

  it('marks a thread holding an unsent draft', async () => {
    const drafting = {
      id: 't1',
      messages: [
        { id: 'm1', internalDate: '1000', labelIds: ['INBOX'], payload: { headers: [] } },
        { id: 'm2', internalDate: '2000', labelIds: ['DRAFT'], payload: { headers: [] } },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: drafting })

    const [summary] = (await listThreads(api)).threads
    expect(summary!.hasDraft).toBe(true)
    expect(summary!.answered).toBe(false)
  })

  it('reads the category from Gmail’s own label', async () => {
    for (const [label, category] of [
      ['CATEGORY_PROMOTIONS', 'promotions'],
      ['CATEGORY_SOCIAL', 'social'],
      ['CATEGORY_UPDATES', 'updates'],
      ['CATEGORY_FORUMS', 'forums'],
      ['CATEGORY_PERSONAL', 'primary'],
    ] as const) {
      const { api } = gmail([{ id: 't1' }], {
        t1: {
          id: 't1',
          messages: [
            {
              id: 'm1',
              internalDate: '1000',
              labelIds: ['INBOX', label],
              payload: { headers: [] },
            },
          ],
        },
      })

      expect((await listThreads(api)).threads[0]!.category).toBe(category)
    }
  })

  it('leaves category null when Gmail assigns none', async () => {
    const { api } = gmail([{ id: 't1' }], {
      t1: {
        id: 't1',
        messages: [
          { id: 'm1', internalDate: '1000', labelIds: ['INBOX'], payload: { headers: [] } },
        ],
      },
    })

    expect((await listThreads(api)).threads[0]!.category).toBeNull()
  })

  const filed = {
    id: 't1',
    messages: [
      {
        id: 'm1',
        internalDate: '1000',
        labelIds: ['INBOX', 'UNREAD', 'IMPORTANT', 'CATEGORY_UPDATES', 'Label_12'],
        payload: { headers: [] },
      },
    ],
  }
  const USER_LABELS = [{ id: 'Label_12', name: 'Work/Clients', type: 'user' }]

  it('excludes system labels from the label list', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: filed }, USER_LABELS)

    expect((await listThreads(api)).threads[0]!.labels).toEqual(['Work/Clients'])
  })

  it('names the labels a thread is filed under, rather than showing their ids', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: filed }, USER_LABELS)

    expect((await listThreads(api)).threads[0]!.labels).toEqual(['Work/Clients'])
  })

  it('drops a label it cannot name rather than showing the raw id', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: filed }, [])

    expect((await listThreads(api)).threads[0]!.labels).toEqual([])
  })

  it('returns basic metadata summaries without optional Gmail requests', async () => {
    const { api, seen } = gmail([], {}, USER_LABELS)
    const summaries = await summarizeThreadMetadata(
      api,
      [{ id: 't1', kind: 'readable', messages: filed.messages as never }],
      undefined,
      { basic: true },
    )

    expect(summaries).toHaveLength(1)
    expect(summaries[0]).toMatchObject({
      id: 't1',
      labels: [],
      automationUnknown: true,
      detailsPending: true,
      hasInvite: false,
    })
    expect(seen).toEqual([])
  })

  it('asks Gmail for the label names once, not once per thread', async () => {
    const ids = ['t1', 't2', 't3']
    const threads = Object.fromEntries(
      ids.map((id) => [
        id,
        {
          id,
          messages: filed.messages.map((message) => ({
            ...message,
            id: `${id}-${message.id}`,
            threadId: id,
          })),
        },
      ]),
    )
    const { api, seen } = gmail(
      ids.map((id) => ({ id })),
      threads,
      USER_LABELS,
    )

    await listThreads(api)

    expect(seen.filter((u) => new URL(u).pathname.endsWith('/labels'))).toHaveLength(1)
  })

  it('extracts an unsubscribe URL from a List-Unsubscribe header', async () => {
    const newsletter = (unsubscribe: string) => ({
      id: 't1',
      messages: [
        {
          id: 'm1',
          internalDate: '1000',
          labelIds: ['INBOX'],
          payload: { headers: [header('List-Unsubscribe', unsubscribe)] },
        },
      ],
    })

    const both = gmail([{ id: 't1' }], {
      t1: newsletter('<mailto:stop@list.test>, <https://list.test/unsub?u=9>'),
    })
    expect((await listThreads(both.api)).threads[0]!.unsubscribeUrl).toBe(
      'https://list.test/unsub?u=9',
    )

    const mailtoOnly = gmail([{ id: 't1' }], { t1: newsletter('<mailto:stop@list.test>') })
    expect((await listThreads(mailtoOnly.api)).threads[0]!.unsubscribeUrl).toBeNull()
  })

  it('asks for the recipient and unsubscribe headers in the same request', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api)

    const asked = new URL(seen.find((u) => u.includes('/threads/t1'))!).searchParams.getAll(
      'metadataHeaders',
    )
    expect(asked).toContain('To')
    expect(asked).toContain('Cc')
    expect(asked).toContain('Reply-To')
    expect(asked).toContain('List-Unsubscribe')
  })

  it('composes the category into Gmail’s own query grammar', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { category: 'primary' })

    expect(new URL(seen[0]!).searchParams.get('q')).toContain('category:primary')
  })

  it('keeps the user’s query when a category is also set', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { query: 'from:jane', category: 'promotions' })

    const q = new URL(seen[0]!).searchParams.get('q')!
    expect(q).toContain('from:jane')
    expect(q).toContain('category:promotions')
  })

  it('lists Sent by asking for it, not through a second code path', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { mailbox: 'sent' })

    expect(new URL(seen[0]!).searchParams.get('q')).toBe('')
    expect(new URL(seen[0]!).searchParams.getAll('labelIds')).toEqual(['SENT'])
  })

  it('shows a Sent row as the latest message the user sent, kept in place by the reply', async () => {
    const exchange = {
      id: 't1',
      messages: [
        {
          id: 'm1',
          internalDate: '1000',
          labelIds: ['SENT'],
          snippet: 'Here is the agenda',
          payload: { headers: [header('From', 'Ada Holm <ada@syv.ai>')] },
        },
        {
          id: 'm2',
          internalDate: '2000',
          labelIds: ['INBOX', 'UNREAD'],
          snippet: 'Works for us',
          payload: { headers: [header('From', 'Oskar Lind <oskar@example.com>')] },
        },
      ],
    }
    const { api } = gmail([{ id: 't1' }], { t1: exchange })

    const [sent] = (await listThreads(api, { mailbox: 'sent' })).threads
    const [searched] = (await listThreads(api, { query: 'agenda', mailbox: 'sent' })).threads

    expect(sent).toMatchObject({
      from: { email: 'ada@syv.ai' },
      snippet: 'Here is the agenda',
      previewDate: new Date(1000).toISOString(),
      date: new Date(2000).toISOString(),
      messageCount: 2,
      unread: true,
    })
    expect(searched).toMatchObject({
      from: { email: 'oskar@example.com' },
      snippet: 'Works for us',
      date: new Date(2000).toISOString(),
    })
    expect(searched).not.toHaveProperty('previewDate')
  })

  it('defaults to the inbox when no mailbox is named', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { mailbox: 'inbox' })

    expect(new URL(seen[0]!).searchParams.get('q')).toBe('')
    expect(new URL(seen[0]!).searchParams.getAll('labelIds')).toEqual(['INBOX'])
  })

  it('lets an explicit query escape the mailbox, as it escapes the tabs', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { query: 'from:jane', mailbox: 'sent' })

    expect(new URL(seen[0]!).searchParams.get('q')).toBe('from:jane')
  })

  it('returns the page token so the list can load more', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: thread }, [], 'page-2')

    expect((await listThreads(api)).nextPageToken).toBe('page-2')
  })

  it('reports null when there is no further page', async () => {
    const { api } = gmail([{ id: 't1' }], { t1: thread })

    expect((await listThreads(api)).nextPageToken).toBeNull()
  })

  it('passes the page token back to Gmail', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api, { pageToken: 'page-2' })

    expect(new URL(seen[0]!).searchParams.get('pageToken')).toBe('page-2')
  })

  it('asks for each metadata header as its own query parameter', async () => {
    const { api, seen } = gmail([{ id: 't1' }], { t1: thread })

    await listThreads(api)

    const get = new URL(seen.find((u) => u.includes('/threads/t1'))!)
    expect(get.searchParams.getAll('metadataHeaders')).toEqual([
      'Subject',
      'From',
      'Date',
      'Message-ID',
      'To',
      'Cc',
      'Reply-To',
      'List-Unsubscribe',
      'Auto-Submitted',
      'List-Id',
      'Content-Type',
    ])
  })
})

describe('readThread', () => {
  it('keeps escaped quotes, commas and colons inside a display name', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [
                header('From', 'ada@syv.ai'),
                header('To', '"Ada \\"A, B: C\\" Holm" <ada@syv.ai>, "Bob Smith" <bob@syv.ai>'),
                header('Cc', '"Carol, Jones: Esq." <carol@syv.ai>'),
              ],
              mimeType: 'text/plain',
              body: { size: 0 },
            },
          },
        ],
      },
    })

    const [message] = (await readThread(api, 't1')).messages

    expect(message!.to).toEqual([
      { name: 'Ada "A, B: C" Holm', email: 'ada@syv.ai' },
      { name: 'Bob Smith', email: 'bob@syv.ai' },
    ])
    expect(message!.cc).toEqual([{ name: 'Carol, Jones: Esq.', email: 'carol@syv.ai' }])
  })

  it('returns each message with its text body, sender and recipients', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            internalDate: '1000000000000',
            payload: {
              headers: [
                header('Subject', 'Plan'),
                header('From', '"Holm, Ada" <ada@syv.ai>'),
                header('To', '"Doe, Jane" <jane@x.com>, bob@y.com'),
                header('Message-ID', '<plan@syv.ai>'),
              ],
              mimeType: 'text/plain',
              body: { data: b64('here is the plan') },
            },
          },
        ],
      },
    })

    const thread = await readThread(api, 't1')

    expect(thread.subject).toBe('Plan')
    expect(thread.messages[0]).toMatchObject({
      from: { name: 'Holm, Ada', email: 'ada@syv.ai' },
      body: 'here is the plan',
    })
    expect(thread.messages[0]!.to).toEqual([
      { name: 'Doe, Jane', email: 'jane@x.com' },
      { name: 'bob@y.com', email: 'bob@y.com' },
    ])
  })

  it('resolves entity-escaped CID references', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [],
              mimeType: 'multipart/related',
              parts: [
                {
                  mimeType: 'text/html',
                  body: { data: b64('<img src="cid:logo&#64;example.test">') },
                },
                {
                  mimeType: 'image/png',
                  headers: [header('Content-ID', '<logo@example.test>')],
                  body: { data: 'AAEC', size: 3 },
                },
              ],
            },
          },
        ],
      },
    })

    expect((await readThread(api, 't1')).messages[0]!.inlineImages).toHaveProperty(
      'logo@example.test',
    )
  })

  it.each([
    { kind: 'prose-only', includeInlineImages: false, body: 'Hello' },
    { kind: 'oversized', includeInlineImages: true, body: 'Hello'.repeat(60_000) },
  ])(
    'does not fetch inline image bytes for a $kind thread read',
    async ({ includeInlineImages, body }) => {
      const { api, seen } = gmail([], {
        t1: {
          id: 't1',
          messages: [
            {
              id: 'm1',
              threadId: 't1',
              payload: {
                headers: [],
                mimeType: 'multipart/related',
                parts: [
                  {
                    mimeType: 'text/html',
                    body: { data: b64(body + '<img src="cid:logo@example.test">') },
                  },
                  {
                    mimeType: 'image/png',
                    headers: [header('Content-ID', '<logo@example.test>')],
                    body: { size: 3, attachmentId: 'inline-1' },
                  },
                ],
              },
            },
          ],
        },
      })

      const thread = await readThread(api, 't1', { includeInlineImages })

      expect(thread.messages[0]!.body).toBe(body)
      expect(thread.messages[0]!.html).toContain('cid:logo@example.test')
      expect(seen.some((url) => url.includes('/attachments/inline-1'))).toBe(false)
    },
  )

  it('resolves CIDs only inside the selected HTML related scope', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [],
              mimeType: 'multipart/mixed',
              parts: [
                {
                  mimeType: 'multipart/related',
                  parts: [
                    {
                      mimeType: 'text/html',
                      body: { data: b64('<img src="cid:logo@example.test">') },
                    },
                    {
                      mimeType: 'image/png',
                      headers: [header('Content-ID', '<logo@example.test>')],
                      body: { data: 'AAEC', size: 3 },
                    },
                  ],
                },
                {
                  mimeType: 'multipart/related',
                  parts: [
                    { mimeType: 'text/html', body: { data: b64('<p>other</p>') } },
                    {
                      mimeType: 'image/png',
                      headers: [header('Content-ID', '<logo@example.test>')],
                      body: { data: 'AQID', size: 3 },
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    })

    expect((await readThread(api, 't1')).messages[0]!.inlineImages).toEqual({
      'logo@example.test': { mimeType: 'image/png', data: 'AAEC' },
    })
  })

  it('resolves referenced inline image parts without changing attachment indexes', async () => {
    const { api, seen } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [],
              mimeType: 'multipart/related',
              parts: [
                { mimeType: 'text/html', body: { data: b64('<img src="cid:logo@example.test">') } },
                {
                  mimeType: 'image/png',
                  filename: 'logo.png',
                  headers: [header('Content-ID', '<logo@example.test>')],
                  body: { size: 3, attachmentId: 'inline-1' },
                },
                {
                  mimeType: 'image/png',
                  filename: 'unused.png',
                  headers: [header('Content-ID', '<unused@example.test>')],
                  body: { size: 3, attachmentId: 'unused' },
                },
              ],
            },
          },
        ],
      },
    })
    const thread = await readThread(api, 't1')
    expect(thread.messages[0]!.inlineImages).toEqual({
      'logo@example.test': { mimeType: 'image/png', data: 'AAEC' },
    })
    expect(thread.messages[0]!.attachments).toEqual([
      { filename: 'logo.png', mimeType: 'image/png', size: 3 },
      { filename: 'unused.png', mimeType: 'image/png', size: 3 },
    ])
    expect(seen.some((url) => url.includes('/attachments/inline-1'))).toBe(true)
    expect(seen.some((url) => url.includes('/attachments/unused'))).toBe(false)
  })

  it('lists a message’s attachments', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            internalDate: '1000',
            payload: {
              headers: [header('Subject', 'The deck')],
              mimeType: 'multipart/mixed',
              parts: [
                { mimeType: 'text/plain', body: { data: b64('see attached') } },
                {
                  mimeType: 'application/pdf',
                  filename: 'q2-deck.pdf',
                  body: { size: 482_113, attachmentId: 'att-1' },
                },
              ],
            },
          },
        ],
      },
    })

    const [message] = (await readThread(api, 't1')).messages

    expect(message!.attachments).toEqual([
      { filename: 'q2-deck.pdf', mimeType: 'application/pdf', size: 482_113 },
    ])
  })

  it('does not mistake the body for an attachment', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [],
              mimeType: 'multipart/alternative',
              parts: [
                { mimeType: 'text/plain', body: { data: b64('the message') } },
                { mimeType: 'text/html', body: { data: b64('<p>the message</p>') } },
              ],
            },
          },
        ],
      },
    })

    expect((await readThread(api, 't1')).messages[0]!.attachments).toEqual([])
  })

  it('finds an attachment nested in a multipart tree', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [],
              mimeType: 'multipart/mixed',
              parts: [
                {
                  mimeType: 'multipart/related',
                  parts: [
                    { mimeType: 'text/html', body: { data: b64('<p>hi</p>') } },
                    {
                      mimeType: 'image/png',
                      filename: 'signature.png',
                      body: { size: 4_096, attachmentId: 'att-2' },
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    })

    expect((await readThread(api, 't1')).messages[0]!.attachments).toEqual([
      { filename: 'signature.png', mimeType: 'image/png', size: 4_096 },
    ])
  })

  it('reads Cc alongside To', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              headers: [
                header('To', 'jane@x.com'),
                header('Cc', '"Doe, Bob" <bob@y.com>, sam@z.com'),
              ],
              mimeType: 'text/plain',
              body: { data: b64('hi') },
            },
          },
        ],
      },
    })

    expect((await readThread(api, 't1')).messages[0]!.cc).toEqual([
      { name: 'Doe, Bob', email: 'bob@y.com' },
      { name: 'sam@z.com', email: 'sam@z.com' },
    ])
  })

  it('shows an untitled thread rather than an empty heading', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          { id: 'm1', threadId: 't1', payload: { mimeType: 'text/plain', body: { size: 0 } } },
        ],
      },
    })

    expect((await readThread(api, 't1')).subject).toBe('(no subject)')
  })

  it('carries the html body and the text body side by side', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            internalDate: '1000000000000',
            payload: {
              headers: [header('Subject', 'Newsletter')],
              mimeType: 'multipart/alternative',
              parts: [
                { mimeType: 'text/plain', body: { data: b64('the plain one') } },
                { mimeType: 'text/html', body: { data: b64('<p>the <b>html</b> one</p>') } },
              ],
            },
          },
        ],
      },
    })

    const [message] = (await readThread(api, 't1')).messages

    expect(message!.body).toBe('the plain one')
    expect(message!.html).toBe('<p>the <b>html</b> one</p>')
  })

  it('leaves html null for a text-only message', async () => {
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: { headers: [], mimeType: 'text/plain', body: { data: b64('hi') } },
          },
        ],
      },
    })

    const [message] = (await readThread(api, 't1')).messages
    expect(message!.body).toBe('hi')
    expect(message!.html).toBeNull()
  })
})

describe('textOnly', () => {
  it('keeps an HTML bottom-posted reply after a bounded forwarded quote', async () => {
    const html =
      '<p>-----Original Message-----</p><p>From: Ada</p><p>Date: Tue</p><p>Subject: Plan</p><blockquote><p>Old proposal.</p><p>Old dates.</p></blockquote><p>The dates work for me.</p>'
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: { mimeType: 'text/html', body: { data: b64(html) } },
          },
        ],
      },
    })

    const thread = await readThread(api, 't1')
    expect(textOnly(thread).messages[0]!.body).toBe('The dates work for me.')
    expect(textOnly(thread, { full: true }).messages[0]!.body).toBe(thread.messages[0]!.body)
    expect(thread.messages[0]!.html).toBe(html)
  })

  it('cleans complete HTML quote spans only for the CLI and leaves the original projection intact', async () => {
    const html =
      '<p>On Tuesday Ada wrote:</p><blockquote><p>Old first paragraph.</p><p>Old second paragraph.</p><blockquote><p>Nested older history.</p></blockquote></blockquote><p>New bottom-posted answer.</p>'
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: { mimeType: 'text/html', body: { data: b64(html) } },
          },
        ],
      },
    })
    const thread = await readThread(api, 't1')
    const before = structuredClone(thread)
    expect(thread.messages[0]!.body).toBe(
      'On Tuesday Ada wrote:\n\nOld first paragraph.\n\nOld second paragraph.\n\nNested older history.\n\nNew bottom-posted answer.',
    )
    expect(textOnly(thread).messages[0]!.body).toBe('New bottom-posted answer.')
    expect(textOnly(thread, { full: true }).messages[0]!.body).toBe(thread.messages[0]!.body)
    expect(thread).toEqual(before)
    expect(thread.messages[0]!.html).toBe(html)
  })

  it('prefers plain originals over HTML alternatives and retains ambiguous malformed HTML', async () => {
    const plain = 'The complete authored plain message.\r\n--\r\nKeep this separator.'
    const html = '<p>On Tuesday Ada wrote:</p><blockquote><p>Old quoted text.</p>'
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: {
              mimeType: 'multipart/alternative',
              parts: [
                { mimeType: 'text/plain', body: { data: b64(plain) } },
                { mimeType: 'text/html', body: { data: b64(html) } },
              ],
            },
          },
          {
            id: 'm2',
            threadId: 't1',
            payload: { mimeType: 'text/html', body: { data: b64(html) } },
          },
        ],
      },
    })
    const thread = await readThread(api, 't1')
    const result = textOnly(thread)
    expect(result.messages.map(({ id }) => id)).toEqual(['m1', 'm2'])
    expect(result.messages[0]!.body).toBe(plain.replace(/\r\n/g, '\n'))
    expect(result.messages[1]!.body).toContain('Old quoted text.')
    expect(textOnly(thread, { full: true }).messages[0]!.body).toBe(plain)
  })

  it('keeps the original prose when a large HTML quote cannot be classified', async () => {
    const history = 'Earlier details. '.repeat(16_000).trim()
    const html =
      '<p>On Tuesday Ada wrote:</p><blockquote>' + history + '</blockquote><p>My answer.</p>'
    const { api } = gmail([], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            payload: { mimeType: 'text/html', body: { data: b64(html) } },
          },
        ],
      },
    })
    const thread = await readThread(api, 't1')
    const full = textOnly(thread, { full: true }).messages[0]!.body
    expect(full).toContain(history)
    expect(full.endsWith('My answer.')).toBe(true)
    expect(textOnly(thread).messages[0]!.body).toBe(full)
  })

  it('drops recognized quoted history by default and preserves the complete body with full', () => {
    const thread = {
      id: 't1',
      subject: 'Plan',
      webUrl: 'https://mail.google.com/…',
      messages: [
        {
          id: 'm1',
          from: 'Jane',
          to: [],
          date: '2026-08-04T09:00:00.000Z',
          body: 'The plan is ready.\n\nOn Tue, Jane wrote:\n> previous message',
          html: null,
        },
      ],
    } as never
    expect(textOnly(thread).messages[0]!.body).toBe('The plan is ready.')
    expect(textOnly(thread, { full: true }).messages[0]!.body).toBe(
      'The plan is ready.\n\nOn Tue, Jane wrote:\n> previous message',
    )
  })

  it('drops html entirely, so the agent never receives markup', () => {
    const projected = textOnly({
      id: 't1',
      subject: 'Newsletter',
      webUrl: 'https://mail.google.com/…',
      messages: [
        {
          id: 'm1',
          from: 'Jane',
          to: ['ada@syv.ai'],
          date: '2026-08-04T09:00:00.000Z',
          body: 'the plain one',
          html: '<p>the html one</p>',
          inlineImages: { logo: { mimeType: 'image/png', data: 'AAEC' } },
        },
      ],
    } as never)

    expect(projected.messages[0]).toEqual({
      id: 'm1',
      from: 'Jane',
      to: ['ada@syv.ai'],
      date: '2026-08-04T09:00:00.000Z',
      body: 'the plain one',
    })
    expect('html' in projected.messages[0]!).toBe(false)
    expect('inlineImages' in projected.messages[0]!).toBe(false)
  })
})

describe('unread, counts and freshness', () => {
  it('composes is:unread into the one query grammar', async () => {
    const { api, seen } = gmail([], {})

    await listThreads(api, { unread: true })

    expect(queryParam(seen[0]!)).toBe('is:unread')
    expect(new URL(seen[0]!).searchParams.getAll('labelIds')).toEqual(['INBOX'])
  })

  it('composes the category and unread together', async () => {
    const { api, seen } = gmail([], {})

    await listThreads(api, { query: 'from:jane', category: 'promotions', unread: true })

    const asked = queryParam(seen[0]!)
    expect(asked).toContain('from:jane')
    expect(asked).toContain('category:promotions')
    expect(asked).toContain('is:unread')
  })

  it('leaves the query alone when unread is off', async () => {
    const { api, seen } = gmail([], {})

    await listThreads(api, { unread: false })

    expect(queryParam(seen[0]!)).not.toContain('is:unread')
  })

  it('stamps a page with when it was actually obtained', async () => {
    const { api } = gmail([], {})
    const before = Date.now()

    const page = await listThreads(api)

    expect(Date.parse(page.syncedAt)).toBeGreaterThanOrEqual(before)
  })

  it('reads exact inbox counts from the label, not an estimate', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ threadsTotal: 431, threadsUnread: 7 }),
      text: async () => '',
    })) as unknown as typeof globalThis.fetch
    const api = new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl })

    expect(await fetchMailCounts(api)).toEqual({ unread: 7, total: 431 })
  })

  it('gives no number rather than a wrong one when the count fails', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
      text: async () => 'boom',
    })) as unknown as typeof globalThis.fetch
    const api = new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl })

    expect(await fetchMailCounts(api)).toBeNull()
  })
})

describe('addresses', () => {
  it('keeps the address as well as the name, and lowercases it', async () => {
    const { api } = gmail([{ id: 't1' }], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            internalDate: '1000',
            payload: {
              mimeType: 'text/plain',
              headers: [header('Subject', 'Hi'), header('From', '"Mette Nielsen" <Mette@SYV.ai>')],
              body: { data: b64('hi') },
            },
          },
        ],
      },
    })

    const { from } = (await readThread(api, 't1')).messages[0]!

    expect(from).toEqual({ name: 'Mette Nielsen', email: 'mette@syv.ai' })
  })

  it('offers no address when the header carries nothing that looks like one', async () => {
    const { api } = gmail([{ id: 't1' }], {
      t1: {
        id: 't1',
        messages: [
          {
            id: 'm1',
            threadId: 't1',
            internalDate: '1000',
            payload: {
              mimeType: 'text/plain',
              headers: [header('Subject', 'Hi'), header('From', 'Mail Delivery Subsystem')],
              body: { data: b64('hi') },
            },
          },
        ],
      },
    })

    const { from } = (await readThread(api, 't1')).messages[0]!

    expect(from).toEqual({ name: 'Mail Delivery Subsystem', email: '' })
  })
})

describe('category counts', () => {
  function counting(body: unknown) {
    const seen: string[] = []
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url)
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }
    })
    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })
    return { api, seen }
  }

  it('counts the ids Gmail returns rather than trusting an estimate', async () => {
    const { api } = counting({
      threads: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      resultSizeEstimate: 41,
    })

    expect(await fetchCategoryUnread(api, 'promotions')).toEqual({ count: 3, more: false })
  })

  it('asks for unread threads in the INBOX, not for the whole category', async () => {
    const { api, seen } = counting({ threads: [] })

    await fetchCategoryUnread(api, 'promotions')

    const q = new URL(seen[0]!).searchParams.get('q')
    expect(new URL(seen[0]!).searchParams.getAll('labelIds')).toEqual(['INBOX'])
    expect(q).toContain('category:promotions')
    expect(q).toContain('is:unread')
  })

  it('says `more` when the answer ran past a page', async () => {
    const { api } = counting({ threads: [{ id: 'a' }], nextPageToken: 'p2' })

    expect(await fetchCategoryUnread(api, 'updates')).toEqual({ count: 1, more: true })
  })

  it('answers null for one tab rather than failing the picker', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({}),
      text: async () => '{}',
    }))
    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })

    expect(await fetchCategoryUnread(api, 'social')).toBeNull()
  })

  it('covers every tab the picker offers', async () => {
    const { api, seen } = counting({ threads: [{ id: 'a' }] })

    const counts = await fetchCategoryCounts(api)

    expect(Object.keys(counts).sort()).toEqual([
      'forums',
      'primary',
      'promotions',
      'social',
      'updates',
    ])
    expect(seen).toHaveLength(5)
  })
})

describe('thread mutations', () => {
  function writable() {
    const posts: { url: string; body: unknown }[] = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      posts.push({ url, body: JSON.parse(String(init.body)) })
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' }
    })
    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })
    return { posts, api }
  }

  const MODIFY = 'https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/modify'

  it('marks a thread read by removing UNREAD from it', async () => {
    const { posts, api } = writable()

    await setThreadRead(api, 't1', true)

    expect(posts).toEqual([{ url: MODIFY, body: { removeLabelIds: ['UNREAD'] } }])
  })

  it('marks a thread unread by adding UNREAD back', async () => {
    const { posts, api } = writable()

    await setThreadRead(api, 't1', false)

    expect(posts).toEqual([{ url: MODIFY, body: { addLabelIds: ['UNREAD'] } }])
  })

  it('stars and unstars through the same endpoint, in opposite directions', async () => {
    const { posts, api } = writable()

    await setThreadStarred(api, 't1', true)
    await setThreadStarred(api, 't1', false)

    expect(posts[0]).toEqual({ url: MODIFY, body: { addLabelIds: ['STARRED'] } })
    expect(posts[1]).toEqual({ url: MODIFY, body: { removeLabelIds: ['STARRED'] } })
  })

  it('archives by removing INBOX — the thread stays, it just leaves the inbox', async () => {
    const { posts, api } = writable()

    await archiveThread(api, 't1')

    expect(posts).toEqual([{ url: MODIFY, body: { removeLabelIds: ['INBOX'] } }])
  })

  it('trashes through /trash, NOT by adding a TRASH label', async () => {
    const { posts, api } = writable()

    await trashThread(api, 't1')

    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/trash')
    expect(JSON.stringify(posts[0]!.body)).not.toContain('TRASH')
  })

  it('undoes an archive by adding INBOX back', async () => {
    const { posts, api } = writable()

    await unarchiveThread(api, 't1')

    expect(posts).toEqual([{ url: MODIFY, body: { addLabelIds: ['INBOX'] } }])
  })

  it('undoes a trash through /untrash, not a label change', async () => {
    const { posts, api } = writable()

    await untrashThread(api, 't1')

    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/untrash')
  })

  it('lets a refusal through rather than reporting a write that did not happen', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
      json: async () => ({}),
    }))
    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })

    await expect(archiveThread(api, 't1')).rejects.toThrow()
  })
})

describe('send, draft and reply', () => {
  function rawOf(body: unknown): string {
    const raw =
      (body as { raw?: string; message?: { raw?: string } }).raw ??
      (body as { message?: { raw?: string } }).message?.raw
    if (raw === undefined) throw new Error('the request carried no raw message')
    return Buffer.from(raw, 'base64url').toString('utf8')
  }

  function headerIn(raw: string, name: string): string | undefined {
    const line = raw
      .split('\r\n\r\n')[0]!
      .split('\r\n')
      .find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`))
    return line?.slice(line.indexOf(':') + 1).trim()
  }

  function mailbox(thread?: Record<string, unknown>, sendResponse: unknown = { id: 'm-9' }) {
    const posts: { url: string; method: string; body: unknown }[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST' && init?.method !== 'PUT') {
        return { ok: true, status: 200, json: async () => thread ?? {}, text: async () => '{}' }
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      const raw = (body.raw ?? (body.message as { raw?: string } | undefined)?.raw) as
        string | undefined
      if (raw !== undefined && !/^[A-Za-z0-9_-]+$/.test(raw)) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { errors: [{ reason: 'invalidArgument' }] } }),
          json: async () => ({}),
        }
      }
      posts.push({ url, method: init?.method ?? 'POST', body })
      return { ok: true, status: 200, json: async () => sendResponse, text: async () => '{}' }
    })
    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })
    return { posts, api }
  }

  const THREAD = {
    id: 't1',
    messages: [
      {
        id: 'm1',
        threadId: 't1',
        labelIds: ['INBOX'],
        internalDate: '1000',
        payload: {
          mimeType: 'text/plain',
          body: { size: 0 },
          headers: [
            header('Message-ID', '<msg-1@mail.example>'),
            header('Subject', 'Q2 budget'),
            header('From', 'Ada Holm <ada@syv.ai>'),
            header('To', 'me@syv.ai'),
          ],
        },
      },
      {
        id: 'm2',
        threadId: 't1',
        labelIds: ['SENT'],
        internalDate: '2000',
        payload: {
          mimeType: 'text/plain',
          body: { size: 0 },
          headers: [
            header('Message-ID', '<msg-2@mail.example>'),
            header('Subject', 'Re: Q2 budget'),
            header('From', 'me@syv.ai'),
            header('To', 'ada@syv.ai'),
          ],
        },
      },
      {
        id: 'm3',
        threadId: 't1',
        labelIds: ['INBOX'],
        internalDate: '3000',
        payload: {
          mimeType: 'text/plain',
          body: { size: 0 },
          headers: [
            header('Message-ID', '<msg-3@mail.example>'),
            header('Subject', 'Re: Q2 budget'),
            header('From', 'Ada Holm <ada@syv.ai>'),
            header('To', 'me@syv.ai'),
            header('Cc', 'Bo <bo@syv.ai>'),
          ],
        },
      },
    ],
  }

  it('posts a base64url raw message to messages/send', async () => {
    const { posts, api } = mailbox()

    const result = await sendMessage(api, {
      to: ['ada@syv.ai'],
      subject: 'Q2 budget',
      body: 'Here it is.',
    })

    expect(posts).toHaveLength(1)
    expect(posts[0]!.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
    expect(headerIn(rawOf(posts[0]!.body), 'To')).toBe('ada@syv.ai')
    expect(result.id).toBe('m-9')
  })

  it('reports an uncertain outcome when the response body cannot be read', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
      text: async () => '<html>',
    }))
    const flaky = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })

    await expect(
      sendMessage(flaky, { to: ['ada@syv.ai'], subject: 'x', body: 'y' }),
    ).rejects.toMatchObject({ name: 'GoogleWriteUncertainError' })
  })

  it('normalizes RFC comments and adjacent references when threading a draft', async () => {
    const thread = structuredClone(THREAD)
    thread.messages[2]!.payload.headers = [
      header('Message-ID', ' (latest) <msg-3@mail.example> (comment)'),
      header('References', '<msg-1@mail.example>(root) <msg-2@mail.example>'),
    ]
    const { posts, api } = mailbox(thread)

    await createDraft(api, { to: ['ada@syv.ai'], subject: 'Reply', body: 'Hi' }, 't1')

    const raw = rawOf(posts[0]!.body)
    expect(headerIn(raw, 'In-Reply-To')).toBe('<msg-3@mail.example>')
    expect(headerIn(raw, 'References')).toBe(
      '<msg-1@mail.example> <msg-2@mail.example> <msg-3@mail.example>',
    )
  })

  it('drafts through the drafts endpoint, filed into its thread', async () => {
    const { posts, api } = mailbox(THREAD, { id: 'd-1' })

    const result = await createDraft(
      api,
      { to: ['ada@syv.ai'], subject: 'Q2 budget', body: 'Draft.' },
      't1',
    )

    expect(posts[0]!.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/drafts')
    expect((posts[0]!.body as { message: { threadId?: string } }).message.threadId).toBe('t1')
    expect(headerIn(rawOf(posts[0]!.body), 'In-Reply-To')).toBe('<msg-3@mail.example>')
    expect(headerIn(rawOf(posts[0]!.body), 'References')).toBe('<msg-3@mail.example>')
    expect(result.id).toBe('d-1')
  })

  it('updates a draft in place and preserves its id', async () => {
    const { posts, api } = mailbox(undefined, { id: 'd-1' })

    const result = await createDraft(
      api,
      {
        to: ['ada@syv.ai'],
        subject: 'Revised',
        body: 'Replacement body',
      },
      undefined,
      'd-1',
    )

    expect(posts[0]!.url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/drafts/d-1')
    expect(posts[0]!.method).toBe('PUT')
    expect(headerIn(rawOf(posts[0]!.body), 'Subject')).toBe('Revised')
    expect(result).toEqual({ id: 'd-1' })
  })

  it('carries In-Reply-To AND References so the reply stays in its thread', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.')

    const raw = rawOf(posts[0]!.body)
    expect(headerIn(raw, 'In-Reply-To')).toBe('<msg-3@mail.example>')
    expect(headerIn(raw, 'References')).toBe(
      '<msg-1@mail.example> <msg-2@mail.example> <msg-3@mail.example>',
    )
  })

  it('addresses the reply to the last sender who is not the user', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.')

    const raw = rawOf(posts[0]!.body)
    expect(headerIn(raw, 'To')).toBe('ada@syv.ai')
  })

  it('does not copy the thread’s Cc unless reply-all was asked for', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.')

    expect(headerIn(rawOf(posts[0]!.body), 'Cc')).toBeUndefined()
  })

  it('copies the Cc when reply-all is asked for explicitly', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.', { all: true })

    expect(headerIn(rawOf(posts[0]!.body), 'Cc')).toBe('bo@syv.ai')
  })

  it('does not double the Re: prefix on an already-Re: subject', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.')

    expect(headerIn(rawOf(posts[0]!.body), 'Subject')).toBe('Re: Q2 budget')
  })

  it('adds Re: when the thread subject has none', async () => {
    const plain = {
      id: 't2',
      messages: [
        {
          id: 'm1',
          labelIds: ['INBOX'],
          internalDate: '1000',
          payload: {
            headers: [
              header('Message-ID', '<only@mail.example>'),
              header('Subject', 'Lunch'),
              header('From', 'ada@syv.ai'),
            ],
          },
        },
      ],
    }
    const { posts, api } = mailbox(plain)

    await replyToThread(api, 't2', 'Yes.')

    expect(headerIn(rawOf(posts[0]!.body), 'Subject')).toBe('Re: Lunch')
  })

  it('files the reply into the thread by id, not only by headers', async () => {
    const { posts, api } = mailbox(THREAD)

    await replyToThread(api, 't1', 'Looks right to me.')

    expect((posts[0]!.body as { threadId?: string }).threadId).toBe('t1')
  })

  it('checks the resolved reply target before sending', async () => {
    const { api, posts } = mailbox(THREAD)
    let checked: unknown

    await replyToThread(api, 't1', 'Looks right to me.', {
      checkTarget: (target) => {
        checked = target
        throw new Error('target changed')
      },
    }).catch(() => undefined)

    expect(checked).toMatchObject({ to: ['ada@syv.ai'], subject: 'Re: Q2 budget' })
    expect(posts).toHaveLength(0)
  })

  it('refuses to reply to a thread with nothing to reply to', async () => {
    const { api } = mailbox({ id: 't3', messages: [] })

    await expect(replyToThread(api, 't3', 'Hello?')).rejects.toThrow(/no message/i)
  })
})

describe('the composer surface', () => {
  interface DraftRecord {
    id: string
    threadId?: string
    raw: string
  }

  function decode(raw: string): string {
    return Buffer.from(raw, 'base64url').toString('utf8')
  }

  function headerIn(raw: string, name: string): string | undefined {
    const lines = raw.split('\r\n\r\n')[0]!.split('\r\n')
    const unfolded = lines.reduce<string[]>((headers, line) => {
      if (/^[ \t]/.test(line) && headers.length > 0)
        headers[headers.length - 1] += ` ${line.trim()}`
      else headers.push(line)
      return headers
    }, [])
    const line = unfolded.find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`))
    return line?.slice(line.indexOf(':') + 1).trim()
  }

  function refuse(status: number, reason: string) {
    return {
      ok: false,
      status,
      text: async () => JSON.stringify({ error: { errors: [{ reason }] } }),
      json: async () => ({}),
    }
  }

  function ok(body: unknown) {
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }

  function composer(
    options: {
      drafts?: DraftRecord[]
      draftPages?: DraftRecord[][]
      thread?: Record<string, unknown>
      sendAs?: { sendAsEmail: string; isDefault?: boolean }[]
      sendAsScope?: boolean
      attachment?: { data: string; size: number }
      sendWithoutId?: boolean
    } = {},
  ) {
    const drafts = new Map(
      [...(options.drafts ?? []), ...(options.draftPages ?? []).flat()].map((d) => [
        d.id,
        { ...d },
      ]),
    )
    const calls: { method: string; url: string; body?: unknown }[] = []
    let nextId = drafts.size + 1

    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = new URL(url).pathname
      const body =
        init?.body === undefined
          ? undefined
          : (JSON.parse(String(init.body)) as Record<string, unknown>)
      calls.push({ method, url, body })

      const rawOf = (b: Record<string, unknown> | undefined): string | undefined =>
        (b?.message as { raw?: string } | undefined)?.raw ?? (b?.raw as string | undefined)

      const raw = rawOf(body)
      if (raw !== undefined) {
        if (!/^[A-Za-z0-9_-]+$/.test(raw)) return refuse(400, 'invalidArgument')
        if (path.endsWith('/messages/send') && headerIn(decode(raw), 'To') === '') {
          return refuse(400, 'invalidArgument')
        }
      }

      if (path.endsWith('/settings/sendAs')) {
        if (options.sendAsScope === false) return refuse(403, 'insufficientPermissions')
        return ok({ sendAs: options.sendAs ?? [{ sendAsEmail: 'Ada@syv.ai', isDefault: true }] })
      }

      if (path.includes('/attachments/')) {
        return ok(options.attachment ?? { data: 'AAEC', size: 3 })
      }

      if (path.endsWith('/drafts') && method === 'POST') {
        const id = `d-${nextId++}`
        const threadId = (body?.message as { threadId?: string } | undefined)?.threadId
        drafts.set(id, { id, raw: raw!, ...(threadId === undefined ? {} : { threadId }) })
        return ok({ id, message: { id: `m-${id}`, threadId } })
      }

      if (path.endsWith('/drafts') && method === 'GET') {
        const pageToken = new URL(url).searchParams.get('pageToken')
        const pageIndex = pageToken === null ? 0 : Number(pageToken)
        const pageDrafts = options.draftPages?.[pageIndex] ?? [...drafts.values()]
        return ok({
          drafts: pageDrafts.map((d) => ({ id: d.id })),
          ...(options.draftPages !== undefined && pageIndex + 1 < options.draftPages.length
            ? { nextPageToken: String(pageIndex + 1) }
            : {}),
        })
      }

      if (path.endsWith('/drafts/send')) {
        const id = String((body as { id?: string } | undefined)?.id)
        if (!drafts.has(id)) return refuse(404, 'notFound')
        drafts.delete(id)
        return ok(options.sendWithoutId ? {} : { id: 'm-sent' })
      }

      const draftId = path.startsWith('/gmail/v1/users/me/drafts/')
        ? decodeURIComponent(path.split('/').pop()!)
        : null

      if (draftId !== null) {
        if (!drafts.has(draftId)) return refuse(404, 'notFound')
        if (method === 'PUT') {
          const threadId = (body?.message as { threadId?: string } | undefined)?.threadId
          drafts.set(draftId, {
            id: draftId,
            raw: raw!,
            ...(threadId === undefined ? {} : { threadId }),
          })
          return ok({ id: draftId })
        }
        if (method === 'DELETE') {
          drafts.delete(draftId)
          return { ok: true, status: 204, json: async () => ({}), text: async () => '' }
        }
        const record = drafts.get(draftId)!
        return ok({ id: draftId, message: messageFromRaw(record) })
      }

      return ok(options.thread ?? {})
    })

    const api = new GoogleApi({
      accessToken: async () => 'at-1',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })
    return { api, calls, drafts }
  }

  function partData(content: string, encoding: string | undefined): string {
    const bytes =
      encoding?.toLowerCase() === 'base64'
        ? Buffer.from(content.replace(/\r\n/g, ''), 'base64')
        : Buffer.from(content, 'utf8')
    return bytes.toString('base64url')
  }

  function messageFromRaw(record: DraftRecord): Record<string, unknown> {
    const text = decode(record.raw)
    const [head = '', ...rest] = text.split('\r\n\r\n')
    const headers = head
      .split('\r\n')
      .reduce<string[]>((lines, line) => {
        if (/^[ \t]/.test(line) && lines.length > 0) lines[lines.length - 1] += ` ${line.trim()}`
        else lines.push(line)
        return lines
      }, [])
      .map((line) => ({
        name: line.slice(0, line.indexOf(':')),
        value: line.slice(line.indexOf(':') + 1).trim(),
      }))
    const contentType = headerIn(text, 'Content-Type') ?? ''
    const body = rest.join('\r\n\r\n')

    if (contentType.startsWith('multipart/alternative')) {
      const boundary = /boundary="([^"]+)"/.exec(contentType)![1]!
      const chunks = body.split(`--${boundary}`).slice(1, -1)
      const parts = chunks.map((chunk) => {
        const [partHead = '', ...partRest] = chunk.replace(/^\r\n/, '').split('\r\n\r\n')
        return {
          mimeType: partHead.includes('text/html') ? 'text/html' : 'text/plain',
          body: {
            data: partData(
              partRest.join('\r\n\r\n'),
              /Content-Transfer-Encoding:\s*(\S+)/i.exec(partHead)?.[1],
            ),
          },
        }
      })
      return { id: `m-${record.id}`, threadId: record.threadId, payload: { headers, parts } }
    }

    return {
      id: `m-${record.id}`,
      threadId: record.threadId,
      payload: {
        headers,
        mimeType: 'text/plain',
        body: { data: partData(body, headerIn(text, 'Content-Transfer-Encoding') ?? undefined) },
      },
    }
  }

  const MAIL = { to: ['bo@example.com'], subject: 'Q2 budget', body: 'Here it is.' }

  const THREAD = {
    id: 't1',
    messages: [
      {
        id: 'm1',
        labelIds: ['INBOX'],
        internalDate: '1000',
        payload: {
          headers: [
            header('Message-ID', '<msg-1@mail.example>'),
            header('Subject', 'Q2 budget'),
            header('From', 'Bo Berg <bo@example.com>'),
            header('To', 'ada@syv.ai'),
          ],
        },
      },
      {
        id: 'm2',
        labelIds: ['INBOX'],
        internalDate: '2000',
        payload: {
          headers: [
            header('Message-ID', '<msg-2@mail.example>'),
            header('Subject', 'Re: Q2 budget'),
            header('From', 'Bo Berg <bo@example.com>'),
            header('To', 'ada@syv.ai'),
            header('Cc', 'Cec <cec@example.com>'),
          ],
        },
      },
    ],
  }

  describe('sendInThread', () => {
    it('threads on the whole References chain, not just the parent', async () => {
      const { api, calls } = composer({ thread: THREAD })

      await sendInThread(api, 't1', MAIL)

      const post = calls.find((c) => c.url.endsWith('/messages/send'))!
      const raw = decode((post.body as { raw: string }).raw)
      expect(headerIn(raw, 'References')).toBe('<msg-1@mail.example> <msg-2@mail.example>')
      expect(headerIn(raw, 'In-Reply-To')).toBe('<msg-2@mail.example>')
    })

    it('takes recipients from the caller, never from the thread', async () => {
      const { api, calls } = composer({ thread: THREAD })

      await sendInThread(api, 't1', { ...MAIL, to: ['someone@else.example'], cc: ['x@y.example'] })

      const post = calls.find((c) => c.url.endsWith('/messages/send'))!
      const raw = decode((post.body as { raw: string }).raw)
      expect(headerIn(raw, 'To')).toBe('someone@else.example')
      expect(headerIn(raw, 'Cc')).toBe('x@y.example')
      expect(raw).not.toContain('cec@example.com')
    })

    it('files the send into its thread by id as well as by header', async () => {
      const { api, calls } = composer({ thread: THREAD })

      await sendInThread(api, 't1', MAIL)

      const post = calls.find((c) => c.url.endsWith('/messages/send'))!
      expect((post.body as { threadId?: string }).threadId).toBe('t1')
    })

    it('reads the thread as metadata — the body is never needed to thread', async () => {
      const { api, calls } = composer({ thread: THREAD })

      await sendInThread(api, 't1', MAIL)

      const read = calls.find((c) => c.method === 'GET' && c.url.includes('/threads/'))!
      expect(read.url).toContain('format=metadata')
    })

    it('refuses a send with no recipient the way Google does', async () => {
      const { api } = composer({ thread: THREAD })

      await expect(sendInThread(api, 't1', { ...MAIL, to: [] })).rejects.toThrow()
    })
  })

  describe('saveDraft', () => {
    it('creates when there is no draftId, and files it in the thread', async () => {
      const { api, calls, drafts } = composer()

      const result = await saveDraft(api, MAIL, { threadId: 't1' })

      expect(result.id).toBe('d-1')
      expect(drafts.size).toBe(1)
      const post = calls.find((c) => c.method === 'POST')!
      expect((post.body as { message: { threadId?: string } }).message.threadId).toBe('t1')
    })

    it('updates in place when given a draftId, rather than making a second draft', async () => {
      const { api, calls, drafts } = composer({ drafts: [{ id: 'd-1', raw: 'AAAA' }] })

      const result = await saveDraft(api, MAIL, { draftId: 'd-1' })

      expect(result.id).toBe('d-1')
      expect(drafts.size).toBe(1)
      expect(calls.some((c) => c.method === 'PUT')).toBe(true)
      expect(calls.some((c) => c.method === 'POST')).toBe(false)
    })

    it('preserves nested inline and remote attachments through read and save', async () => {
      const original = Buffer.from([0, 1, 2, 253])
      const remote = Buffer.from([255, 254, 253])
      let saved = ''
      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname
        if (path.endsWith('/drafts/d-attachment') && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { message: { raw: string } }
          saved = decode(body.message.raw)
          return ok({ id: 'd-attachment' })
        }
        if (path.endsWith('/drafts/d-attachment')) {
          return ok({
            id: 'd-attachment',
            message: {
              id: 'm-attachment',
              payload: {
                mimeType: 'multipart/mixed',
                parts: [
                  {
                    mimeType: 'multipart/alternative',
                    parts: [{ mimeType: 'text/plain', body: { data: 'old' } }],
                  },
                  {
                    filename: 'inline.bin',
                    mimeType: 'application/octet-stream',
                    headers: [
                      header('Content-Disposition', 'inline; filename="inline.bin"'),
                      header('Content-ID', '<inline-image>'),
                    ],
                    body: { data: original.toString('base64url'), size: 4 },
                  },
                  {
                    mimeType: 'multipart/related',
                    parts: [
                      {
                        filename: 'remote.bin',
                        mimeType: 'application/octet-stream',
                        body: { attachmentId: 'a-remote', size: 3 },
                      },
                      {
                        filename: 'empty.bin',
                        mimeType: 'application/octet-stream',
                        body: { data: '', size: 0 },
                      },
                    ],
                  },
                ],
              },
            },
          })
        }
        if (path.endsWith('/messages/m-attachment/attachments/a-remote')) {
          return ok({ data: remote.toString('base64url'), size: remote.length })
        }
        return ok({})
      })
      const api = new GoogleApi({
        accessToken: async () => 'at-1',
        fetch: fetchImpl as unknown as typeof globalThis.fetch,
      })

      const read = await readDraft(api, 'd-attachment')
      expect(read.draftId).toBe('d-attachment')
      await saveDraft(api, { ...MAIL, subject: 'Edited subject' }, { draftId: read.draftId })

      expect(saved).toContain('Edited subject')
      expect(saved).toContain('filename="inline.bin"')
      expect(saved).toContain('Content-Disposition: inline; filename="inline.bin"')
      expect(saved).toContain('Content-ID: <inline-image>')
      expect(saved).toContain('filename="remote.bin"')
      expect(saved).toContain('filename="empty.bin"')
      expect(saved).toContain(original.toString('base64'))
      expect(saved).toContain(remote.toString('base64'))

      await saveDraft(
        api,
        { ...MAIL, attachments: [] },
        { draftId: read.draftId, replaceAttachments: true },
      )

      expect(saved).not.toContain('filename="inline.bin"')
      expect(saved).not.toContain('filename="remote.bin"')
      expect(saved).not.toContain('filename="empty.bin"')
    })

    it('carries the threading headers on every save, not only on send', async () => {
      const { api, calls } = composer({ drafts: [{ id: 'd-1', raw: 'AAAA' }], thread: THREAD })

      await saveDraft(api, MAIL, { draftId: 'd-1', threadId: 't1' })

      const put = calls.find((c) => c.method === 'PUT')!
      const raw = decode((put.body as { message: { raw: string } }).message.raw)
      expect(headerIn(raw, 'References')).toBe('<msg-1@mail.example> <msg-2@mail.example>')
    })

    it('reports a 404 on an unknown draft rather than silently creating one', async () => {
      const { api } = composer()

      await expect(saveDraft(api, MAIL, { draftId: 'gone' })).rejects.toMatchObject({
        code: 'not-found',
      })
    })

    it('does not read the thread when the draft belongs to no thread', async () => {
      const { api, calls } = composer()

      await saveDraft(api, MAIL, {})

      expect(calls.some((c) => c.url.includes('/threads/'))).toBe(false)
    })
  })

  describe('sendDraft', () => {
    it('does not report success when Gmail omits the sent message ID', async () => {
      const { api } = composer({ drafts: [{ id: 'd-1', raw: 'AAAA' }], sendWithoutId: true })

      await expect(sendDraft(api, 'd-1')).rejects.toMatchObject({
        name: 'GoogleWriteUncertainError',
      })
    })

    it('sends through drafts/send so Gmail deletes the draft atomically', async () => {
      const { api, calls, drafts } = composer({ drafts: [{ id: 'd-1', raw: 'AAAA' }] })

      const result = await sendDraft(api, 'd-1')

      expect(calls.some((c) => c.url.endsWith('/drafts/send'))).toBe(true)
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
      expect(drafts.size).toBe(0)
      expect(result.id).toBe('m-sent')
    })
  })

  describe('deleteDraft', () => {
    it('deletes', async () => {
      const { api, drafts } = composer({ drafts: [{ id: 'd-1', raw: 'AAAA' }] })

      await deleteDraft(api, 'd-1')

      expect(drafts.size).toBe(0)
    })
  })

  describe('listSendAs', () => {
    it('lowercases the addresses, because they are compared against headers', async () => {
      const { api } = composer({ sendAs: [{ sendAsEmail: 'Ada@Syv.ai', isDefault: true }] })

      expect(await listSendAs(api)).toEqual(['ada@syv.ai'])
    })

    it('returns one entry for an account with no aliases, not zero', async () => {
      const { api } = composer()

      expect(await listSendAs(api)).toHaveLength(1)
    })

    it('returns every alias, so reply-all can exclude all of them', async () => {
      const { api } = composer({
        sendAs: [
          { sendAsEmail: 'ada@syv.ai', isDefault: true },
          { sendAsEmail: 'ada.holm@syv.ai' },
        ],
      })

      expect(await listSendAs(api)).toEqual(['ada@syv.ai', 'ada.holm@syv.ai'])
    })

    it('surfaces a missing scope as `scope`, not as an empty list', async () => {
      const { api } = composer({ sendAsScope: false })

      await expect(listSendAs(api)).rejects.toMatchObject({ code: 'scope' })
    })
  })

  describe('fetchAttachment', () => {
    it('converts base64url to standard base64', async () => {
      const bytes = Buffer.from([0xfb, 0xef, 0xbe])
      const { api } = composer({
        attachment: { data: bytes.toString('base64url'), size: bytes.length },
      })

      const part = await fetchAttachment(api, 'm1', 'a1', {
        filename: 'q2.pdf',
        mimeType: 'application/pdf',
      })

      expect(part.data).toBe(bytes.toString('base64'))
      expect(part.data).toMatch(/[+/]/)
      expect(Buffer.from(part.data, 'base64')).toEqual(bytes)
    })

    it('carries the filename and type through, since the wire answer has neither', async () => {
      const { api } = composer()

      const part = await fetchAttachment(api, 'm1', 'a1', {
        filename: 'q2.pdf',
        mimeType: 'application/pdf',
      })

      expect(part.filename).toBe('q2.pdf')
      expect(part.mimeType).toBe('application/pdf')
    })
  })

  describe('listDrafts', () => {
    it('summarises each draft with who it is to and what it says', async () => {
      const { api } = composer({
        drafts: [{ id: 'd-1', threadId: 't1', raw: toBase64Url(buildRfc822(MAIL)) }],
      })

      const [draft] = await listDrafts(api)

      expect(draft!.draftId).toBe('d-1')
      expect(draft!.threadId).toBe('t1')
      expect(draft!.subject).toBe('Q2 budget')
      expect(draft!.to.map((a) => a.email)).toEqual(['bo@example.com'])
    })

    it('paginates through drafts and reads metadata for drafts on later pages', async () => {
      const firstPage = Array.from({ length: 50 }, (_, index) => ({
        id: `d-${index}`,
        raw: toBase64Url(buildRfc822(MAIL)),
      }))
      const last = {
        id: 'd-older',
        threadId: 't-older',
        raw: toBase64Url(
          buildRfc822({ to: ['older@example.com'], subject: 'Older draft', body: 'Keep this' }),
        ),
      }
      const { api, calls } = composer({ draftPages: [firstPage, [last]] })

      const drafts = await listDrafts(api)
      const older = drafts.find((draft) => draft.draftId === 'd-older')

      expect(older).toMatchObject({
        draftId: 'd-older',
        threadId: 't-older',
        subject: 'Older draft',
        snippet: '',
      })
      expect(older?.to.map((recipient) => recipient.email)).toEqual(['older@example.com'])
      const pageRequests = calls.filter((call) => new URL(call.url).pathname.endsWith('/drafts'))
      expect(pageRequests).toHaveLength(2)
      expect(new URL(pageRequests[0]!.url).searchParams.get('pageToken')).toBeNull()
      expect(new URL(pageRequests[1]!.url).searchParams.get('pageToken')).toBe('1')
    })

    it('reports a draft with no recipient as an empty list, not a fabricated one', async () => {
      const raw = toBase64Url(buildRfc822({ ...MAIL, to: [] }))
      const { api } = composer({ drafts: [{ id: 'd-1', raw }] })

      const [draft] = await listDrafts(api)

      expect(draft!.to).toEqual([])
      expect(draft!.threadId).toBeNull()
    })
  })

  describe('readDraft', () => {
    it('reads a draft Holi wrote back byte-exact, because of the marker', async () => {
      const markdown = '**bold** and a [link](https://syv.ai)'
      const raw = toBase64Url(buildRfc822({ ...MAIL, body: markdown, html: '<p>rendered</p>' }))
      const { api } = composer({ drafts: [{ id: 'd-1', threadId: 't1', raw }] })

      const draft = await readDraft(api, 'd-1')

      expect(draft.foreign).toBe(false)
      expect(draft.markdown).toBe(markdown)
      expect(draft.subject).toBe('Q2 budget')
      expect(draft.text).toBe(markdown)
      expect(draft.to.map((a) => a.email)).toEqual(['bo@example.com'])
    })

    it('reads draft attachment bytes and inline metadata for composer snapshots', async () => {
      const attachment = {
        filename: 'résumé.txt',
        mimeType: 'text/plain',
        data: Buffer.from('file contents').toString('base64'),
        disposition: 'inline' as const,
        contentId: 'original-1',
      }
      const { api } = composer()
      vi.spyOn(api, 'get').mockResolvedValueOnce({
        id: 'd-1',
        message: {
          id: 'm-d1',
          payload: {
            mimeType: 'multipart/mixed',
            headers: [
              { name: 'To', value: 'bo@example.com' },
              { name: 'Subject', value: 'Q2 budget' },
              { name: 'X-Holi-Source', value: 'markdown' },
            ],
            parts: [
              {
                mimeType: 'text/plain',
                body: { data: Buffer.from(MAIL.body).toString('base64url') },
              },
              {
                mimeType: attachment.mimeType,
                filename: attachment.filename,
                headers: [
                  { name: 'Content-Disposition', value: 'inline; filename="résumé.txt"' },
                  { name: 'Content-ID', value: 'original-1' },
                ],
                body: { data: Buffer.from(attachment.data, 'base64').toString('base64url') },
              },
            ],
          },
        },
      } as never)

      const draft = await readDraft(api, 'd-1')

      expect(draft.attachments).toEqual([attachment])
    })

    it('marks a draft written elsewhere as foreign, with no markdown to trust', async () => {
      const raw = toBase64Url(
        [
          'To: bo@example.com',
          'Subject: Written in Gmail',
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset="UTF-8"',
          '',
          'plain words',
        ].join('\r\n'),
      )
      const { api } = composer({ drafts: [{ id: 'd-1', raw }] })

      const draft = await readDraft(api, 'd-1')

      expect(draft.foreign).toBe(true)
      expect(draft.markdown).toBeNull()
      expect(draft.html).toBeNull()
      expect(draft.text).toBe('plain words')
    })

    it('preserves the leading blank lines a reply is written into', async () => {
      const markdown = '\n\nmy answer\n\n---\n\n> what they wrote\n'
      const raw = toBase64Url(buildRfc822({ ...MAIL, body: markdown, html: '<p>x</p>' }))
      const { api } = composer({ drafts: [{ id: 'd-1', threadId: 't1', raw }] })

      const draft = await readDraft(api, 'd-1')

      expect(draft.markdown).toBe(markdown)
    })

    it('carries cc and bcc recipients back from an existing draft', async () => {
      const raw = toBase64Url(
        buildRfc822({ ...MAIL, cc: ['cec@example.com'], bcc: ['hidden@example.com'] }),
      )
      const { api } = composer({ drafts: [{ id: 'd-1', raw }] })
      const draft = await readDraft(api, 'd-1')

      expect(draft.cc.map((a) => a.email)).toEqual(['cec@example.com'])
      expect(draft.bcc.map((a) => a.email)).toEqual(['hidden@example.com'])
    })

    it('reports a 404 for a draft that is gone', async () => {
      const { api } = composer()

      await expect(readDraft(api, 'gone')).rejects.toMatchObject({ code: 'not-found' })
    })
  })
})

describe('fetchMessageAttachments', () => {
  function messageWith(payload: unknown, data = 'AAEC') {
    const fetchImpl = vi.fn(async (url: string) => {
      const body = new URL(url).pathname.includes('/attachments/')
        ? { data, size: 3 }
        : { id: 'm1', payload }
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }
    })
    return new GoogleApi({
      accessToken: async () => 'at',
      fetch: fetchImpl as unknown as typeof globalThis.fetch,
    })
  }

  it('finds an attachment however deeply nested, and fetches its bytes', async () => {
    const api = messageWith({
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', body: { data: 'aGk' } },
        {
          mimeType: 'multipart/related',
          parts: [
            {
              filename: 'q2.pdf',
              mimeType: 'application/pdf',
              body: { attachmentId: 'a1', size: 3 },
            },
          ],
        },
      ],
    })

    const parts = await fetchMessageAttachments(api, 'm1')

    expect(parts).toHaveLength(1)
    expect(parts[0]!.filename).toBe('q2.pdf')
    expect(parts[0]!.mimeType).toBe('application/pdf')
  })

  it('converts the bytes to standard base64 on the way through', async () => {
    const bytes = Buffer.from([0xfb, 0xef, 0xbe])
    const api = messageWith(
      {
        mimeType: 'multipart/mixed',
        parts: [
          { filename: 'x.bin', mimeType: 'application/octet-stream', body: { attachmentId: 'a1' } },
        ],
      },
      bytes.toString('base64url'),
    )

    const [part] = await fetchMessageAttachments(api, 'm1')

    expect(part!.data).toBe(bytes.toString('base64'))
  })

  it('ignores a body part, which has no attachmentId', async () => {
    const api = messageWith({
      mimeType: 'multipart/mixed',
      parts: [{ mimeType: 'text/plain', body: { data: 'aGk' } }],
    })

    expect(await fetchMessageAttachments(api, 'm1')).toEqual([])
  })

  it('returns nothing for a message with no attachments at all', async () => {
    const api = messageWith({ mimeType: 'text/plain', body: { data: 'aGk' } })

    expect(await fetchMessageAttachments(api, 'm1')).toEqual([])
  })
})
