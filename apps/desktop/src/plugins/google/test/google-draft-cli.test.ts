import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyVaultSnapshot } from '@holi/shared'
import { CapabilityError } from '../../../main/capabilities/error'
import { resolveArgv } from '../../../main/bridge/cli'
import {
  createCapabilityRegistry,
  type CapabilityContext,
} from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import type { GoogleAccountsManager } from '../main/accounts'
import { googleCapabilities, GOOGLE_NAMESPACES } from '../main/capabilities'
import type { ScheduledSends } from '../main/scheduled-send'

afterEach(() => vi.unstubAllGlobals())

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const context = (
  remote: string,
  root = '/unused',
  files: { path: string; updatedAt: string }[] = [],
): CapabilityContext => ({
  remote,
  root,
  bundle: null,
  snapshot: async () => ({ ...emptyVaultSnapshot(), files }),
  claims: async () => [],
  core: noCoreServices(),
})

function rig(scheduledSends?: ScheduledSends) {
  const calls: { remote: string; url: string; method: string; body?: unknown }[] = []
  const sessionFor = async (remote: string) => ({
    accountSub: 'account:' + remote,
    getAccessToken: async () => 'token:' + remote,
  })
  const accounts = {
    list: (remote: string) => [{ sub: 'account:' + remote, email: 'account@example.test' }],
    sessionFor,
    bindingFor: async (remote: string) => ({
      session: await sessionFor(remote),
      revision: remote,
      isCurrent: () => true,
    }),
  } as unknown as GoogleAccountsManager
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const remote = String(new Headers(init?.headers).get('Authorization')).slice(7)
      const method = init?.method ?? 'GET'
      const url = String(input)
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ remote, url, method, ...(body === undefined ? {} : { body }) })
      const threadId = decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? '')
      const response = url.includes('/attachments/attachment-1')
        ? { data: Buffer.from('retained attachment bytes').toString('base64url') }
        : url.includes('/threads/')
          ? {
              id: threadId,
              messages: [
                {
                  id: 'old',
                  threadId,
                  payload: {
                    mimeType: 'text/plain',
                    body: { size: 0 },
                    headers: [{ name: 'Message-ID', value: '<old@example.test>' }],
                  },
                },
                {
                  id: 'draft',
                  threadId,
                  labelIds: ['DRAFT'],
                  payload: {
                    mimeType: 'text/plain',
                    body: { size: 0 },
                    headers: [{ name: 'Message-ID', value: '<draft@example.test>' }],
                  },
                },
                {
                  id: 'latest',
                  threadId,
                  payload: {
                    mimeType: 'text/plain',
                    body: { size: 0 },
                    headers: [
                      { name: 'Message-ID', value: ' (latest) <"id with space"@-example> (tail)' },
                      {
                        name: 'References',
                        value:
                          '(first) <first@example.test><second@example.test>\r\n \t<prior@example.test>',
                      },
                    ],
                  },
                },
              ],
            }
          : url.includes('/drafts/') && method === 'GET'
            ? {
                id: 'draft id/1',
                message: {
                  id: 'draft-message',
                  threadId: 'current-thread',
                  payload: {
                    mimeType: 'multipart/mixed',
                    parts: [
                      {
                        mimeType: 'text/plain',
                        body: { data: Buffer.from('old body').toString('base64url'), size: 8 },
                      },
                      {
                        mimeType: 'application/octet-stream',
                        filename: 'retained.bin',
                        body: { attachmentId: 'attachment-1', size: 25 },
                      },
                      {
                        mimeType: 'image/png',
                        headers: [
                          { name: 'Content-Disposition', value: 'inline; filename=""' },
                          { name: 'Content-ID', value: '<inline-image>' },
                        ],
                        body: {
                          data: Buffer.from('inline image bytes').toString('base64url'),
                          size: 18,
                        },
                      },
                      {
                        mimeType: 'application/octet-stream',
                        headers: [{ name: 'Content-Disposition', value: 'attachment' }],
                        body: {
                          data: Buffer.from('unnamed attachment bytes').toString('base64url'),
                          size: 25,
                        },
                      },
                    ],
                    headers: [
                      { name: 'To', value: 'Old Person\r\n <old-to@example.test>' },
                      { name: 'Cc', value: 'old-cc@example.test' },
                      { name: 'Bcc', value: 'old-bcc@example.test' },
                      { name: 'Subject', value: 'Old\r\n subject' },
                      { name: 'In-Reply-To', value: '<parent@example.test>\r\n \t' },
                      { name: 'References', value: '<root@example.test> <parent@example.test>' },
                    ],
                  },
                },
              }
            : { id: url.includes('/drafts/') ? 'draft id/1' : 'new-draft' }
      return new Response(JSON.stringify(response), { status: 200 })
    }),
  )
  const registry = createCapabilityRegistry()
  registry.register(
    GOOGLE_NAMESPACES,
    googleCapabilities({
      sendQuestion: async () => {},
      accounts,
      dataFor: async () => null,
      ...(scheduledSends === undefined ? {} : { scheduledSends }),
      settings: {
        read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
        write: async () => {},
      },
    }),
  )
  const run = async (
    remote: string,
    argv: string[],
    stdin: string | null = null,
    root = '/unused',
    files: { path: string; updatedAt: string }[] = [],
  ) => {
    const request = resolveArgv(['google', ...argv], registry.commands(), stdin)
    if (request.kind !== 'run') throw new Error(`expected run, got ${request.kind}`)
    return registry.run(request.name, 'cli', context(remote, root, files), request.params)
  }
  const resolve = (argv: string[]) => resolveArgv(['google', ...argv], registry.commands(), null)
  return { calls, run, resolve, commands: registry.commands() }
}

function rawMessage(call: { body?: unknown }): string {
  const body = call.body as { message: { raw: string } }
  return Buffer.from(body.message.raw, 'base64url').toString('utf8')
}

function messageBody(message: string): string {
  const encoded = message.split('\r\n\r\n').at(-1)
  return Buffer.from(encoded?.trim() ?? '', 'base64').toString('utf8')
}

describe('google draft CLI', () => {
  it('parses repeated and comma-separated cc/bcc and preserves the body from stdin', async () => {
    const { calls, run } = rig()
    await run(
      'vault/one',
      [
        'draft',
        '--to',
        'to@example.test',
        '--subject',
        'Hello',
        '--cc',
        'one@example.test,two@example.test',
        '--cc',
        'three@example.test',
        '--bcc',
        'hidden@example.test,also-hidden@example.test',
        '--bcc',
        'last@example.test',
      ],
      'body from stdin\n',
    )
    expect(calls).toHaveLength(1)
    const message = rawMessage(calls[0]!)
    expect(message).toContain('Cc: one@example.test, two@example.test, three@example.test')
    expect(message).toContain(
      'Bcc: hidden@example.test, also-hidden@example.test, last@example.test',
    )
    expect(messageBody(message)).toBe('body from stdin\n')
  })

  it('threads the draft to the latest non-draft message with legal CFWS and adjacent/folded references', async () => {
    const { calls, run } = rig()
    await run(
      'vault/one',
      ['draft', '--to', 'to@example.test', '--subject', 'Re', '--thread', 'thread/1'],
      'reply',
    )
    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ['GET', `${BASE}/threads/thread%2F1?format=full`],
      ['POST', `${BASE}/drafts`],
    ])
    const message = rawMessage(calls[1]!)
    expect(message).toContain('In-Reply-To: <"id with space"@-example>')
    expect(message).toContain(
      'References: <first@example.test> <second@example.test> <prior@example.test> <"id with space"@-example>',
    )
  })

  it('includes a disposable vault attachment in the draft', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-google-draft-'))
    try {
      await writeFile(join(root, 'attachment.txt'), 'fixture attachment bytes')
      const { calls, run } = rig()
      await run(
        'vault/one',
        ['draft', '--to', 'to@example.test', '--subject', 'Attached', '--attach', 'attachment.txt'],
        'body',
        root,
        [{ path: 'attachment.txt', updatedAt: '' }],
      )
      const message = rawMessage(calls[0]!)
      expect(message).toContain('filename="attachment.txt"')
      expect(message).toContain(Buffer.from('fixture attachment bytes').toString('base64'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reads the current draft body as fenced plain text without HTML or attachment bytes', async () => {
    const { calls, run } = rig()
    const result = await run('vault/one', ['draft-read', 'draft id/1'])
    expect(result.value).toMatchObject({
      body: expect.stringContaining('old body'),
      subject: expect.stringContaining('Old'),
      attachments: expect.arrayContaining([
        {
          filename: expect.stringContaining('retained.bin'),
          mimeType: 'application/octet-stream',
        },
      ]),
    })
    expect(result.text).toContain('<untrusted id=')
    expect(JSON.stringify(result.value)).not.toContain('<html>')
    expect(JSON.stringify(result.value)).not.toContain('bytes')
    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ['GET', `${BASE}/drafts/draft%20id%2F1?format=full`],
    ])
  })

  it('updates a draft body only while retaining its current fields and reply headers', async () => {
    const { calls, run } = rig()
    await run(
      'vault/one',
      ['draft', '--update', 'draft id/1', '--thread', 'current-thread'],
      'new body',
    )
    const write = calls.find(({ method }) => method === 'PUT')!
    const message = rawMessage(write)
    expect(message).toContain('To: old-to@example.test')
    expect(message).toContain('Cc: old-cc@example.test')
    expect(message).toContain('Bcc: old-bcc@example.test')
    expect(message).toContain('Subject: Old subject')
    expect(message).toContain('In-Reply-To: <parent@example.test>')
    expect(message).toContain('References: <root@example.test> <parent@example.test>')
    expect(message).toContain('filename="retained.bin"')
    expect(message).toContain(Buffer.from('retained attachment bytes').toString('base64'))
    expect(message).toContain('Content-ID: <inline-image>')
    expect(message).toContain('Content-Disposition: inline')
    expect(message).toContain(Buffer.from('inline image bytes').toString('base64'))
    expect(message).toContain('Content-Disposition: attachment')
    expect(message).toContain(Buffer.from('unnamed attachment bytes').toString('base64'))
    expect(message).toContain(Buffer.from('new body').toString('base64'))
    expect(write.body).toMatchObject({ message: { threadId: 'current-thread' } })
  })

  it('updates exactly one encoded draft via PUT while retaining its draft id', async () => {
    const { calls, run } = rig()
    await run(
      'vault/one',
      ['draft', '--update', 'draft id/1', '--to', 'to@example.test', '--subject', 'Changed'],
      'replacement',
    )
    const write = calls.find(({ method }) => method === 'PUT')!
    expect(write).toMatchObject({
      url: `${BASE}/drafts/draft%20id%2F1`,
      body: { id: 'draft id/1' },
    })
    expect(calls.some(({ method, url }) => method === 'POST' || url.endsWith('/send'))).toBe(false)
    const message = rawMessage(write)
    expect(message).toContain('To: to@example.test')
    expect(message).toContain('Cc: old-cc@example.test')
    expect(message).toContain('Bcc: old-bcc@example.test')
    expect(message).toContain('Subject: Changed')
    expect(message).toContain('In-Reply-To: <parent@example.test>')
    expect(message).toContain(Buffer.from('replacement').toString('base64'))
  })

  it('does not fall back to creating a draft if an update target is missing', async () => {
    const { calls, run } = rig()
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: 'missing' } }), { status: 404 }),
    )
    vi.stubGlobal('fetch', fetch)
    await expect(
      run(
        'vault/one',
        ['draft', '--update', 'gone', '--to', 'to@example.test', '--subject', 'x'],
        'x',
      ),
    ).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([])
  })

  it('uses the account selected for the calling vault', async () => {
    const { calls, run } = rig()
    await run('owner/one', ['draft', '--to', 'one@example.test', '--subject', 'one'], 'one')
    await run('owner/two', ['draft', '--to', 'two@example.test', '--subject', 'two'], 'two')
    expect(calls.map(({ remote }) => remote)).toEqual(['token:owner/one', 'token:owner/two'])
  })

  it('rejects direct-send Bcc before network access and rejects extra fields with --draft', async () => {
    const { calls, run } = rig()
    await expect(
      run(
        'vault/one',
        ['send', '--to', 'to@example.test', '--subject', 'x', '--bcc', 'hidden@example.test'],
        'body',
      ),
    ).rejects.toThrow(/bcc/i)
    await expect(
      run('vault/one', ['send', '--draft', 'existing', '--to', 'other@example.test']),
    ).rejects.toThrow(/alternatives/i)
    expect(calls).toEqual([])
  })

  it.each([
    [['--to', 'eve@x.io']],
    [['--cc', 'eve@x.io']],
    [['--bcc', 'eve@x.io']],
    [['--subject', 'New']],
    [['--attach', 'a.pdf']],
    [['--body', 'New text']],
    [['--to', '']],
    [['--cc', '']],
    [['--subject', '']],
    [['--body', '']],
  ])('sends no draft together with something the draft would not take: %j', async (extra) => {
    const { calls, run } = rig()
    await expect(run('vault/one', ['send', '--draft', 'existing', ...extra])).rejects.toMatchObject(
      { code: 'BAD_REQUEST' },
    )
    expect(calls).toEqual([])
  })

  it('schedules a draft with --at instead of sending it', async () => {
    const schedule = vi.fn(async () => ({
      id: 's1',
      draftId: 'r1',
      sendAt: Date.UTC(2026, 11, 22, 7),
      timeZone: 'Europe/Copenhagen',
      to: ['ada@syv.ai', 'bo@syv.ai'],
      cc: [],
      bcc: ['cy@syv.ai'],
      subject: 'Plan',
      state: 'scheduled',
    }))
    const { calls, run } = rig({ schedule } as unknown as ScheduledSends)
    const argv = [
      'send',
      '--draft',
      'r1',
      '--fingerprint',
      'a'.repeat(64),
      '--at',
      '2026-12-22T08:00',
    ]
    await expect(run('vault/one', argv)).rejects.toThrow(/--zone/)
    await expect(run('vault/one', ['send', '--at', '2026-12-22T08:00'], 'body')).rejects.toThrow(
      /--draft/,
    )
    expect(schedule).not.toHaveBeenCalled()

    await run('vault/one', [
      ...argv,
      '--zone',
      'Europe/Copenhagen',
      '--to',
      'ada@syv.ai,bo@syv.ai',
      '--bcc',
      'cy@syv.ai',
      '--account',
      'account:vault/one',
    ])
    expect(schedule).toHaveBeenCalledWith('vault/one', {
      connectionId: 'account:vault/one',
      draftId: 'r1',
      origin: 'agent',
      confirmed: {
        at: '2026-12-22T08:00',
        zone: 'Europe/Copenhagen',
        to: ['ada@syv.ai', 'bo@syv.ai'],
        cc: [],
        bcc: ['cy@syv.ai'],
        replace: false,
        expectedFingerprint: 'a'.repeat(64),
      },
    })
    expect(calls).toEqual([])

    await run('vault/one', [
      ...argv,
      '--zone',
      'Europe/Copenhagen',
      '--to',
      'ada@syv.ai',
      '--replace',
      '--account',
      'account:vault/one',
    ])
    expect(schedule).toHaveBeenLastCalledWith(
      'vault/one',
      expect.objectContaining({ confirmed: expect.objectContaining({ replace: true }) }),
    )
  })

  it.each([
    [['--at', '']],
    [['--at=']],
    [['--at', 'tomorrow', '--zone', 'Europe/Copenhagen', '--to', 'ada@syv.ai']],
    [['--replace']],
    [['--zone', 'Europe/Copenhagen']],
  ])('sends nothing now when a draft is given half a schedule: %j', async (extra) => {
    const schedule = vi.fn(async () => {
      throw new CapabilityError('BAD_REQUEST', 'not a time')
    })
    const { calls, run } = rig({ schedule } as unknown as ScheduledSends)
    await expect(run('vault/one', ['send', '--draft', 'r1', ...extra])).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(calls).toEqual([])
  })

  it.each([[['--attach', 'a.pdf']], [['--subject', 'New']]])(
    'does not schedule a draft together with something that would change it: %j',
    async (extra) => {
      const schedule = vi.fn(async () => ({}))
      const { run } = rig({ schedule } as unknown as ScheduledSends)
      const argv = [
        'send',
        '--draft',
        'r1',
        '--fingerprint',
        'a'.repeat(64),
        '--at',
        '2026-12-22T08:00',
      ]
      const rest = ['--zone', 'Europe/Copenhagen', '--to', 'ada@syv.ai', ...extra]
      await expect(run('vault/one', [...argv, ...rest])).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
      expect(schedule).not.toHaveBeenCalled()
    },
  )

  it.each([
    [['--draft=', '--to', 'eve@x.io', '--subject', 's']],
    [['--draft', '', '--to', 'eve@x.io', '--subject', 's']],
    [['--cc', '--draft', '--to', 'eve@x.io', '--subject', 's']],
    [['--attach', '--draft', '--to', 'eve@x.io', '--subject', 's']],
    [['--cc', '--draft=x', '--to', 'eve@x.io', '--subject', 's']],
    [['--attach', '--to', '--to', 'eve@x.io', '--subject', 's']],
    [['--attach', '--cc', '--cc', 'eve@x.io', '--to', 'ada@syv.ai', '--subject', 's']],
    [['--to=--cc', '--subject', 's']],
  ])('sends nothing when an option swallowed another or a draft id is empty: %j', async (argv) => {
    const { calls, run } = rig()
    await expect(run('vault/one', ['send', ...argv], 'body')).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(calls).toEqual([])
  })

  it('keeps the send gate reading options as the CLI does', async () => {
    const { commands } = rig()
    const { cli } = commands.find((command) => command.name === 'google.send')!
    const gate = await readFile(
      new URL(
        '../../agent/main/claude/vault/shipped/.claude/hooks/google-send-gate.mjs',
        import.meta.url,
      ),
      'utf8',
    )
    const table = JSON.parse(/^const SEND_OPTIONS = (\{.*\})$/m.exec(gate)![1]!) as {
      values: string[]
      many: string[]
      flags: string[]
    }
    const sorted = (names: readonly (string | undefined)[]) => [...new Set(names)].sort()
    expect(sorted(table.values)).toEqual(sorted([...cli!.values!, cli!.stdin, cli!.stdinUnless]))
    expect(sorted(table.many)).toEqual(sorted(cli!.many!))
    expect(sorted(table.flags)).toEqual(sorted(cli!.flags!))
    expect(cli!.args).toEqual([])
    const everywhere = JSON.parse(
      /^const EVERY_COMMAND = (\{.*\})$/m
        .exec(gate)![1]!
        .replace(/(\w+):/g, '"$1":')
        .replaceAll("'", '"'),
    ) as { values: string[]; flags: string[] }
    const sample: Record<string, string> = { vault: 'owner/repo', fields: 'id' }
    const argv = ['google', 'send', '--draft', 'r1', '--json']
    const given = [
      ...everywhere.values.map((name) => [name, `--${name}`, sample[name] ?? 'x']),
      ...everywhere.flags.map((name) => [name, `--${name}`]),
    ]
    expect(sorted([...everywhere.values, ...everywhere.flags])).toEqual(
      sorted(['vault', 'fields', 'json']),
    )
    for (const [name, ...words] of given) {
      const request = resolveArgv([...argv, ...words], commands, null)
      expect(request, name).toMatchObject({ kind: 'run', params: { draft: 'r1' } })
      expect(request.kind === 'run' && Object.keys(request.params), name).toEqual(['draft'])
    }
  })

  it('refuses an option send does not have', () => {
    const { resolve } = rig()
    expect(resolve(['send', '--draft', 'r1', '--att', '2026-12-22T08:00']).kind).toBe('usage')
    expect(resolve(['send', '--draft', 'r1', '--account', 'ada@syv.ai']).kind).toBe('run')
    expect(resolve(['reply', 't1', '--at', '2026-12-22T08:00']).kind).toBe('usage')
    expect(resolve(['reply', 't1', '--all', '--attach', 'a.pdf']).kind).toBe('stdin')
  })

  it('hands a scheduled message the agent cancels to the person', async () => {
    const cancel = vi.fn(async () => null)
    const { run } = rig({ cancel } as unknown as ScheduledSends)
    await run('vault/one', ['cancel-scheduled', 's1'])
    expect(cancel).toHaveBeenCalledWith('vault/one', 's1', 'agent')
  })
})
