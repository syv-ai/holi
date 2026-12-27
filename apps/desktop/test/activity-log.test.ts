import { describe, expect, it } from 'vitest'
import { createActivityLog, errorLine, errorText, scrubSecrets } from '../src/main/activity/log'
import { GitError } from '../src/main/git'

describe('activity log', () => {
  it('keeps lines oldest first, stamped and numbered', () => {
    const log = createActivityLog({ now: () => '2026-10-24T10:00:00.000Z' })
    log.write({ channel: 'git', message: 'Committed abc1234 Update a.md' })
    log.write({ channel: 'sync', level: 'warn', message: 'Sync: offline', remote: 'o/r' })
    expect(log.entries()).toEqual([
      {
        id: 1,
        at: '2026-10-24T10:00:00.000Z',
        channel: 'git',
        level: 'info',
        message: 'Committed abc1234 Update a.md',
      },
      {
        id: 2,
        at: '2026-10-24T10:00:00.000Z',
        channel: 'sync',
        level: 'warn',
        message: 'Sync: offline',
        remote: 'o/r',
      },
    ])
  })

  it('drops the oldest past its capacity, and ids keep counting', () => {
    const log = createActivityLog({ capacity: 3 })
    for (let i = 1; i <= 5; i++) log.write({ channel: 'app', message: `line ${i}` })
    expect(log.entries().map((e) => e.message)).toEqual(['line 3', 'line 4', 'line 5'])
    expect(log.entries().map((e) => e.id)).toEqual([3, 4, 5])
  })

  it('holds 2000 lines by default', () => {
    const log = createActivityLog()
    for (let i = 0; i < 2100; i++) log.write({ channel: 'app', message: String(i) })
    const all = log.entries()
    expect(all).toHaveLength(2000)
    expect(all[0]!.message).toBe('100')
    expect(all.at(-1)!.message).toBe('2099')
  })

  it('clears, and starts again after', () => {
    const log = createActivityLog({ capacity: 2 })
    log.write({ channel: 'app', message: 'a' })
    log.write({ channel: 'app', message: 'b' })
    log.write({ channel: 'app', message: 'c' })
    log.clear()
    expect(log.entries()).toEqual([])
    log.write({ channel: 'app', message: 'd' })
    expect(log.entries().map((e) => [e.id, e.message])).toEqual([[4, 'd']])
  })

  it('pushes each line as it is written, scrubbed', () => {
    const pushed: string[] = []
    const log = createActivityLog({ onEntry: (e) => pushed.push(`${e.message}|${e.detail}`) })
    log.write({
      channel: 'git',
      level: 'error',
      message: 'Push failed',
      detail:
        "fatal: unable to access 'https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz@github.com/o/r.git/'",
    })
    expect(pushed).toEqual([
      "Push failed|fatal: unable to access 'https://***@github.com/o/r.git/'",
    ])
  })

  it('a push that throws does not throw into the writer', () => {
    const log = createActivityLog({
      onEntry: () => {
        throw new Error('window gone')
      },
    })
    expect(() => log.write({ channel: 'app', message: 'x' })).not.toThrow()
    expect(log.entries()).toHaveLength(1)
  })

  it('drops an empty detail and caps a long one', () => {
    const log = createActivityLog()
    log.write({ channel: 'app', message: 'a', detail: '  \n' })
    log.write({ channel: 'app', message: 'b', detail: 'x'.repeat(10_000) })
    const [a, b] = log.entries()
    expect(a!.detail).toBeUndefined()
    expect(b!.detail!.length).toBe(4000)
  })
})

describe('scrubSecrets', () => {
  it('does not expose a credential suffix or erase a boundary before detection', () => {
    const prefix = 'ghp_' + 'a'.repeat(19)
    const tail = 'fghijklmnopqrstuv'
    for (const text of [prefix + '\u200b' + tail, 'key\x1b[31m' + prefix + tail + '\x1b[0m'])
      expect(scrubSecrets(text)).not.toContain(tail)
  })
  it('masks credentials even with formatting adjacent to or within the value', () => {
    const token = 'ghp_' + 'a'.repeat(36)
    for (const text of [
      'key\u200b' + token,
      '\x1b[31m' + token + '\x1b[0m',
      token.slice(0, 8) + '\u200b' + token.slice(8),
    ])
      expect(scrubSecrets(text)).toContain('***')
  })
  it.each([
    [
      'https://x-access-token:ghs_1234567890abcdefghij@github.com/o/r',
      'https://***@github.com/o/r',
    ],
    ['https://user:pass@example.com/x', 'https://***@example.com/x'],
    ['https://tok@github.com/o/r', 'https://***@github.com/o/r'],
    ['token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123', 'token ***'],
    ['pat github_pat_11ABCDEFG0123456789_abcdefghijk', 'pat ***'],
    ['Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'Authorization: Bearer ***'],
    ['HOLI_GIT_TOKEN=secretvalue other', 'HOLI_GIT_TOKEN=*** other'],
    ['GITHUB_API_KEY=abc', 'GITHUB_API_KEY=***'],
    [
      'access_token: "ya29.abcDEF1234567890" refresh_token=1//secretrefreshvalue',
      'access_token: "***" refresh_token=***',
    ],
    [
      'https://example.com/callback?client_secret=abc123&code=secret',
      'https://example.com/callback?client_secret=***&code=***',
    ],
    [
      '{"access_token":"ya29.secretvalue123456","refresh_token":"1//secretrefreshvalue"}',
      '{"access_token":"***","refresh_token":"***"}',
    ],
  ])('%s', (input, out) => {
    expect(scrubSecrets(input)).toBe(out)
  })

  const fake = (length: number): string => 'a1B2c3D4'.repeat(Math.ceil(length / 8)).slice(0, length)

  it.each([
    ['a name that goes on after the key word', (s: string) => `API_KEYS=${s} TOKEN2=${s}`, 24],
    ['a name in camel case', (s: string) => `aws.secretKey=${s} tokenValue=${s}`, 24],
    ['a value that is itself a name', (s: string) => `{"token": {"access_token": "${s}"}}`, 24],
    [
      'space and a line break around the separator',
      (s: string) => `TOKEN${' '.repeat(12)}=\n${s}`,
      24,
    ],
    ['a long name before the key word', (s: string) => `${'A'.repeat(70)}_TOKEN=${s}`, 24],
    ['a long login in a URL', (s: string) => `https://oauth2:${s}@syv.ai/holi.git`, 1100],
    ['a long quoted value', (s: string) => `api_key: "${s}"`, 9000],
    ['a short Google refresh token', (s: string) => `refreshing with ${'1' + '//'}${s}`, 15],
    ['a Google refresh token after a colon', (s: string) => `grant:${'1' + '//'}${s}`, 40],
    ['a short Google access token', (s: string) => `prefix ${'ya' + '29.'}${s}`, 10],
    ['a quoted query parameter', (s: string) => `GET /cb?token="${s} ${s}"&next=1`, 24],
    ['a basic credential with no header name', (s: string) => `proxy sent basic ${s}`, 24],
    ['a shape only the shared list knows', (s: string) => `key ${'sk_' + 'live_'}${s}`, 24],
  ])('scrubs %s', (_name, line, length) => {
    expect(scrubSecrets(line(fake(length)))).not.toContain(fake(length))
  })

  it.each([
    'sync failed: token: expired',
    '{hasToken: true, remote: "syv-ai/holi"}',
    '[credentials] secret: not found in keychain',
  ])('leaves the log line %s readable', (line) => {
    expect(scrubSecrets(line)).toBe(line)
  })

  it.each(['?', '#'])('preserves legacy URL credential scrubbing before %s', (separator) => {
    expect(scrubSecrets(`https://user:private${separator}part@example.com/path`)).toBe(
      'https://***@example.com/path',
    )
  })

  it('scrubs complete userinfo in URLs with long valid schemes', () => {
    const scheme = `a${'1'.repeat(2048)}`
    expect(scrubSecrets(`${scheme}://user:private@example.com/path`)).toBe(
      `${scheme}://***@example.com/path`,
    )
    expect(scrubSecrets(`${scheme}://git@example.com/path`)).toBe(
      `${scheme}://***@example.com/path`,
    )
  })

  it('leaves ordinary text, a plain URL and an email alone', () => {
    const text = 'Pushed 2 commits to https://github.com/o/r; ask billy@example.com'
    expect(scrubSecrets(text)).toBe(text)
  })
})

describe('errorText', () => {
  it("prefers git's stderr, which says why", () => {
    expect(errorText(new GitError('git push failed (128)', 128, 'fatal: could not read\n'))).toBe(
      'fatal: could not read',
    )
  })
  it('falls back to the message', () => {
    expect(errorText(new Error('boom'))).toBe('boom')
    expect(errorText('plain')).toBe('plain')
  })
})

describe('errorLine', () => {
  it.each([
    ['a warning before it', 'warning: CRLF will be replaced\nfatal: disk full\n', 'disk full'],
    ['a colour around it', '\u001b[31merror: gpg failed\u001b[0m\n[GNUPG:] KEY 1\n', 'gpg failed'],
    ['a list after it', '\nToo large:\n  a.bin\n', 'Too large'],
    ['a secret in it', `refused ghp_${'a'.repeat(36)}\n`, 'refused ***'],
    ['progress on the same line', 'Checking 1%\rChecking 100%\rerror: bad file\r\n', 'bad file'],
    ['control characters in it', 'bad\u0007 \u0000file\n', 'bad file'],
    ['nothing after the prefix', 'fatal:\nno key\n', 'no key'],
    ['nothing printed', '', 'git commit failed (1)'],
  ])('says what git said, with %s', (_, stderr, line) => {
    expect(errorLine(new GitError('git commit failed (1): ', 1, stderr))).toBe(line)
  })
})
