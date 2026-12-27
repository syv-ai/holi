import { describe, expect, it } from 'vitest'
import { redactAddedLines, redactSecrets, redactShownLines } from '../src/holi-memory'
import { replaceSecrets } from '../src/secrets'

const GONE = '<gone>'
const gone = (text: string): string => replaceSecrets(text, () => GONE)
const fill = (unit: string, length: number): string =>
  unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
const fake = (length: number): string => fill('a1B2c3D4', length)
const hex = (length: number): string => fill('a1b2c3d4', length)
const upper = (length: number): string => fill('A1B2', length)
const pem = (label: string): string => `-----${label} PRIVATE KEY-----`
const block = (label: string): string => `-----${label} PGP PRIVATE KEY BLOCK-----`

const PREFIXED: [string, string, (length: number) => string, number][] = [
  ['a Stripe secret key', 'sk_' + 'live_', fake, 16],
  ['a Stripe restricted test key', 'rk_' + 'test_', fake, 16],
  ['a Stripe webhook secret', 'wh' + 'sec_', fake, 16],
  ['a dashed API key', 'sk' + '-', fake, 16],
  ['a GitHub token', 'gh' + 'p_', fake, 16],
  ['a GitHub fine-grained token', 'github' + '_pat_', fake, 20],
  ['a GitLab personal token', 'gl' + 'pat-', fake, 20],
  ['a GitLab deploy token', 'gl' + 'dt-', fake, 20],
  ['a GitLab runner token', 'gl' + 'rt-', fake, 20],
  ['a Slack bot token', 'xo' + 'xb-', fake, 10],
  ['a Slack app token', 'xa' + 'pp-', fake, 10],
  ['an AWS access key id', 'AK' + 'IA', upper, 16],
  ['an AWS temporary access key id', 'AS' + 'IA', upper, 16],
  ['an npm token', 'np' + 'm_', fake, 36],
  ['a PyPI token', 'py' + 'pi-', fake, 32],
  ['a Docker token', 'dck' + 'r_pat_', fake, 20],
  ['a Hugging Face token', 'h' + 'f_', fake, 30],
  ['a Notion token', 'nt' + 'n_', fake, 40],
  ['a Linear key', 'lin' + '_api_', fake, 32],
  ['a Figma token', 'fig' + 'd_', fake, 32],
  ['a DigitalOcean token', 'dop' + '_v1_', hex, 64],
  ['an Atlassian token', 'ATA' + 'TT3x', fake, 20],
  ['a Shopify token', 'shp' + 'at_', hex, 32],
  ['a Google API key', 'AI' + 'za', fake, 35],
  ['a Google access token', 'ya' + '29.', fake, 16],
  ['a Google refresh token', '1' + '//', fake, 24],
]

const SHAPED: [string, string][] = [
  ['a SendGrid key', 'S' + 'G.' + fake(22) + '.' + fake(43)],
  ['a JSON web token', 'ey' + 'J' + fake(20) + '.' + fake(30) + '.' + fake(30)],
  ['a private key block', `${pem('BEGIN RSA')}\n${fake(64)}\n${fake(64)}\n${pem('END RSA')}`],
  ['a PGP private key block', `${block('BEGIN')}\n\n${fake(64)}\n${block('END')}`],
]

const IN_CONTEXT: [string, string, string, string][] = [
  ['a bearer token', 'Authorization: Bearer ', fake(32), ''],
  ['basic authorization', 'Authorization: Basic ', fake(24), ''],
  [
    'a Slack webhook',
    'https://hooks.slack' + '.com/services/',
    `T${upper(8)}/B${upper(8)}/${fake(24)}`,
    '',
  ],
  ['a credential that ends like a file', 'token: ', `${fake(12)}.md`, ''],
  ['a credential in a folder', 'token: ', `kunder/${fake(12)}.md`, ''],
  ['a passphrase that ends like a file', 'password: ', 'correct-horse-battery-staple.json', ''],
  ['a Danish password that ends like a file', 'adgangskode: ', 'Sommer-2026.pdf', ''],
  ['a query password that ends like a file', '/run?db_pwd=', 'Sommer-2026.pdf', '&a=1'],
  ['a password in a URL', 'postgres://ada:', fake(12), '@db.syv.ai:5432/app'],
  ['a URL password with no user', 'redis://:', fake(12), '@cache.syv.ai:6379'],
  ['pwd= in a connection string', 'Server=db.syv.ai Pwd=', fake(12), ''],
  ['an Azure account key', 'EndpointSuffix=core.windows.net;AccountKey=', `${fake(44)}==`, ''],
  ['a JSON password', '{"password": "', 'x', '"}'],
  ['a single-quoted value', "api_key = '", fake(12), "'"],
  ['a password after a colon', 'password: ', fake(10), ' for the staging site'],
  ['a Danish password', 'Adgangskode: ', fake(10), ''],
  ['an AWS secret access key', 'aws_secret_access_key=', fake(40), ''],
  ['an AWS secret access key in words', 'AWS secret access key: ', fake(40), ''],
  ['a secret key in one word', 'secretKey: ', fake(12), ''],
  ['a secret key in JSON', '{"secretKey": "', fake(12), '"}'],
  ['a key name with a prefix', 'HOLI_GIT_TOKEN=', fake(12), ' and more'],
  ['a key name with a suffix', 'DB_PASSWORD_PROD=', fake(12), ''],
  ['a refresh token field', '"refresh_token":"', fake(12), '"'],
  ['a name whose value is a name', '{"token": {"access_token": "', fake(12), '"}}'],
  ['a query parameter', 'https://syv.ai/cb?access_token=', fake(12), '&next=1'],
  ['a bold label', '**Password:** ', fake(10), ''],
  ['a label and value in backticks', '`token`: `', fake(10), '`'],
  ['a value before a closing bracket', '(password: ', fake(10), ').'],
  ['a value in a struck line', '- ~~password: ', fake(10), '~~ · superseded'],
]

const ORDINARY: [string, string][] = [
  ['the word password in a sentence', 'Ask Ada for the password before the demo'],
  ['a password policy', 'Password policy: twelve characters, rotated yearly'],
  ['plural key words', 'Tokens: about 4000 a run. Secrets live with Ada Holm'],
  ['a plural label with a code after it', 'Passwords: 1Password-vault holds them'],
  ['a word after a label', 'Secret: Ada is leaving. Token: expired, Ada renews it'],
  ['an instruction after a label', 'API key: rotate before 2027'],
  ['a number after a label', 'Token-forbrug: cirka 4000'],
  ['a path after a label', 'pwd: /home/ada'],
  ['a document path after a label', 'The access key: kunder/acme-2026.md is missing'],
  ['a file name after a label', 'Token: see-notes.md, then ask Ada'],
  ['a placeholder after a label', 'password: <your password> and token: ${TOKEN}'],
  ['a placeholder assigned', 'PASSWORD=${DB_PASSWORD}'],
  ['a call after a label', 'token: readToken(vault)'],
  ['a count under a key word', 'usage: {"token": {"count": 3}}'],
  ['a quote left open on a line', 'password: "see the note\n- 2026-10-01 · Ada said "yes"'],
  ['query parameters that hold a key word', '/run?max_tokens=4000&secretary=ada&passwordless=true'],
  ['a UUID', 'Case 3f2b8c1e-9d4a-4f6b-8a2e-1c5d7e9f0a3b is closed'],
  ['a commit hash', `Fixed in ${hex(40)}`],
  ['a short commit hash', 'Fixed in 497318f28'],
  [
    'a base64 image',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  ],
  ['an order number', 'Order SO-2026-004512 shipped to Nordlys'],
  ['a CPR-like number', 'Born 010190-1234'],
  ['a phone number', 'Call +45 12 34 56 78'],
  ['a URL with a path', 'See https://syv.ai/customers/nordlys?tab=offers#prices'],
  ['a URL with a port', 'Status is at https://syv.ai:8443/status'],
  ['a URL with a user and no password', 'Clone ssh://git@github.com/syv-ai/holi.git'],
  ['a URL with an empty password', 'See https://user:@example.com/path'],
  ['an email address', 'Write to ada@syv.ai'],
  ['1// in a date', 'Delivered 21//12, ratio 1//2'],
  ['SG. starting a sentence', 'SG. Ada confirmed the Singapore office opens in May.'],
  ['a bearer in prose', 'The bearer of the letter is Ada'],
  ['basic in prose', 'Basic internationalization is enabled'],
  ['an npm setting', 'npm_config_registry is set on the build machine'],
]

describe('the secret detector', () => {
  it.each(PREFIXED)('replaces %s of its shortest length', (_name, prefix, body, least) => {
    expect(gone(`Use ${prefix}${body(least)} here`)).toBe(`Use ${GONE} here`)
  })

  it.each(PREFIXED)('leaves %s one character short alone', (_name, prefix, body, least) => {
    const text = `Use ${prefix}${body(least - 1)} here`
    expect(gone(text)).toBe(text)
  })

  it.each(SHAPED)('replaces %s', (_name, secret) => {
    expect(gone(`Use ${secret} here`)).toBe(`Use ${GONE} here`)
  })

  it.each(IN_CONTEXT)('replaces %s and keeps what names it', (_name, before, secret, after) => {
    expect(gone(`${before}${secret}${after}`)).toBe(`${before}${GONE}${after}`)
  })

  it('redacts an inner password in compact nested JSON and preserves its structure', () => {
    expect(gone('{\"token\":{\"password\":\"demo private suffix\"}}')).toBe(
      '{\"token\":{\"password\":\"<gone>\"}}',
    )
  })

  it.each(ORDINARY)('leaves %s alone', (_name, text) => {
    expect(gone(text)).toBe(text)
  })

  it('redacts passwords after a long valid URL scheme', () => {
    const scheme = `a${'1'.repeat(2048)}`
    const password = fake(24)
    expect(gone(`${scheme}://user:${password}@example.com/path`)).toBe(
      `${scheme}://user:${GONE}@example.com/path`,
    )
  })

  it('replaces a secret once when two patterns find it', () => {
    const token = 'gh' + 'p_' + fake(36)
    expect(gone(`token: ${token}`)).toBe(`token: ${GONE}`)
  })
})

describe('redacting the lines that show', () => {
  const token = 'gh' + 'p_' + fake(36)
  const marked = `«redacted ${token.length} chars»`

  it.each([
    ['coloured', `\x1b[31m${token}\x1b[0m`, marked],
    ['after a coloured word', `\x1b[1mkey\x1b[0m${token}`, `key${marked}`],
    ['after a window title', `\x1b]0;x\x07${token}`, marked],
    ['partly coloured', `${token.slice(0, 8)}\x1b[31m${token.slice(8)}`, marked],
    ...['\u200b', '\0', '\v', '\f', '\u0085', '\u200d', '\u2066'].flatMap(
      (hidden): [string, string, string][] => [
        [`after ${JSON.stringify(hidden)}`, `key${hidden}${token}`, `key${marked}`],
        [
          `around ${JSON.stringify(hidden)}`,
          `${token.slice(0, 8)}${hidden}${token.slice(8)}`,
          marked,
        ],
      ],
    ),
    ['around a direction mark', `${token.slice(0, 8)}\u200e${token.slice(8)}`, marked],
    ['after a direction mark', `key\u200e${token}`, `key\u200e${marked}`],
    ['after a kept mark', `\u05d0\u200f${token}`, `\u05d0\u200f${marked}`],
  ])('replaces a token %s', (_where, text, shown) => {
    expect(redactShownLines(text)).toBe(shown)
  })

  it('redacts a credential formed when terminal and line separators are displayed', () => {
    const token = `ghp_${fake(36)}`
    const hidden = `ghp_${fake(18)}\u2028${fake(18)}`
    for (const text of [
      `visible ${token.slice(0, 8)}\x1b]0;title\x07${token.slice(8)}`,
      `visible ${hidden}`,
    ]) {
      const shown = redactShownLines(text)
      expect(shown).not.toContain(token)
      expect(shown).not.toContain(`ghp_${fake(18)}`)
      expect(shown).toContain('visible')
      expect(shown).toContain('«redacted')
    }
  })

  it('replaces a labelled value whatever does not show around it', () => {
    const value = fake(12)
    for (const hidden of ['\u200e', '\u200b', '\x1b[31m']) {
      const text = redactShownLines(`password:${hidden} ${hidden}${value}${hidden}`)
      expect(text).toContain(`«redacted ${value.length} chars»`)
      expect(text).not.toContain(value)
    }
  })

  it.each(['Token: \u200eexpired', 'password: \u200e<your password>'])(
    'leaves %j alone',
    (text) => {
      expect(redactShownLines(text)).toBe(text)
    },
  )

  it('leaves what it already redacted as it is', () => {
    const once = redactShownLines(`password: \x1b[31m${fake(12)}\x1b[0m`)
    expect(redactShownLines(`\u200b${once}`)).toBe(once)
  })
})

describe('redacting a Holi memory', () => {
  it('leaves what it already redacted as it is', () => {
    for (const text of [
      `password=${fake(12)}`,
      `{"password": "x"}`,
      `token: ${'gh' + 'p_' + fake(36)}`,
    ]) {
      const once = redactSecrets(text)
      expect(once).not.toBe(text)
      expect(redactSecrets(once)).toBe(once)
    }
  })

  it('redacts the lines a write adds and keeps the lines already there', () => {
    const old = `- password=${fake(12)}`
    const added = `- token: ${fake(12)}`
    const out = redactAddedLines(`${old}\n${added}\n`, `${old}\n`).split('\n')
    expect(out[0]).toBe(old)
    expect(out[1]).toBe(redactSecrets(added))
    expect(out[1]).not.toBe(added)
  })

  it('redacts a newly added duplicate secret line but preserves its old occurrence', () => {
    const line = `- token: ${fake(12)}`
    expect(redactAddedLines(`${line}\n${line}\n`, `${line}\n`)).toBe(
      `${line}\n- token: «redacted 12 chars»\n`,
    )
  })

  it('redacts credentials in newly added lines even with hidden or terminal characters', () => {
    const token = `ghp_${fake(36)}`
    const added = `- ${token.slice(0, 8)}\x1b[31m${token.slice(8)}\x1b[0m`
    const hidden = `- ${token.slice(0, 20)}\u200b${token.slice(20)}`
    const old = `- key ${token}`
    expect(redactAddedLines(`${old}\n${added}\n${hidden}\n`, `${old}\n`)).toBe(
      `${old}\n- «redacted 40 chars»\n- «redacted 40 chars»\n`,
    )
  })

  it('redacts a key block that has lines already there inside it', () => {
    const body = fake(64)
    const block = [pem('BEGIN'), 'Proc-Type: 4,ENCRYPTED', '', body, pem('END')].join('\n')
    expect(redactAddedLines(`${block}\n`, `${pem('BEGIN')}\n\n${pem('END')}\n`)).not.toContain(body)
    expect(redactAddedLines(`${block}\n`, `${block}\n`)).toBe(`${block}\n`)
  })
})
