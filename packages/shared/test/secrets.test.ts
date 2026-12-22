import { describe, expect, it } from 'vitest'
import { redactAddedLines, redactSecrets } from '../src/holi-memory'
import { replaceSecrets } from '../src/secrets'

const GONE = '<gone>'
const gone = (text: string): string => replaceSecrets(text, () => GONE)
const fake = (length: number): string => 'a1B2c3D4'.repeat(Math.ceil(length / 8)).slice(0, length)
const pem = (label: string): string => `-----${label} PRIVATE KEY-----`

const SHAPED: [string, string][] = [
  ['a Stripe secret key', 'sk_' + 'live_' + fake(24)],
  ['a Stripe restricted test key', 'rk_' + 'test_' + fake(24)],
  ['a dashed API key', 'sk' + '-' + fake(32)],
  ['a GitHub token', 'gh' + 'p_' + fake(36)],
  ['a GitHub fine-grained token', 'github' + '_pat_' + fake(40)],
  ['a GitLab token', 'gl' + 'pat-' + fake(20)],
  ['a Slack bot token', 'xo' + 'xb-' + fake(24)],
  ['a Slack app token', 'xa' + 'pp-' + '1-A0-' + fake(24)],
  ['an AWS access key id', 'AK' + 'IA' + 'A1B2'.repeat(4)],
  ['an AWS temporary access key id', 'AS' + 'IA' + 'A1B2'.repeat(4)],
  ['an npm token', 'np' + 'm_' + fake(36)],
  ['a Hugging Face token', 'h' + 'f_' + fake(34)],
  ['a SendGrid key', 'S' + 'G.' + fake(22) + '.' + fake(43)],
  ['a Google API key', 'AI' + 'za' + fake(35)],
  ['a Google access token', 'ya' + '29.' + fake(60)],
  ['a Google refresh token', '1' + '//0' + fake(60)],
  ['a JSON web token', 'ey' + 'J' + fake(20) + '.' + fake(30) + '.' + fake(30)],
  ['a private key block', `${pem('BEGIN RSA')}\n${fake(64)}\n${fake(64)}\n${pem('END RSA')}`],
]

const IN_CONTEXT: [string, string, string, string][] = [
  ['a bearer token', 'Authorization: Bearer ', fake(32), ''],
  ['a password in a URL', 'postgres://ada:', fake(12), '@db.syv.ai:5432/app'],
  ['pwd= in a connection string', 'Server=db.syv.ai Pwd=', fake(12), ''],
  ['a JSON password', '{"password": "', 'x', '"}'],
  ['a single-quoted value', "api_key = '", fake(12), "'"],
  ['a password after a colon', 'password: ', fake(10), ' for the staging site'],
  ['an AWS secret access key', 'aws_secret_access_key=', fake(40), ''],
  ['an AWS secret access key in words', 'AWS secret access key: ', fake(40), ''],
  ['a key name with a prefix', 'HOLI_GIT_TOKEN=', fake(12), ' and more'],
  ['a refresh token field', '"refresh_token":"', fake(12), '"'],
  ['a query parameter', 'https://syv.ai/cb?access_token=', fake(12), '&next=1'],
]

const ORDINARY: [string, string][] = [
  ['the word password in a sentence', 'Ask Ada for the password before the demo'],
  ['a password policy', 'Password policy: twelve characters, rotated yearly'],
  ['plural key words', 'Tokens: about 4000 a run. Secrets live with Ada Holm'],
  ['a UUID', 'Case 3f2b8c1e-9d4a-4f6b-8a2e-1c5d7e9f0a3b is closed'],
  ['a commit hash', `Fixed in ${'a1b2c3d4'.repeat(5)}`],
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
  ['an email address', 'Write to ada@syv.ai'],
  ['1// in a date', 'Delivered 21//12, ratio 1//2'],
  ['SG. starting a sentence', 'SG. Ada confirmed the Singapore office opens in May.'],
  ['a bearer in prose', 'The bearer of the letter is Ada'],
  ['an npm setting', 'npm_config_registry is set on the build machine'],
]

describe('the secret detector', () => {
  it.each(SHAPED)('replaces %s', (_name, secret) => {
    expect(gone(`Use ${secret} here`)).toBe(`Use ${GONE} here`)
  })

  it.each(IN_CONTEXT)('replaces %s and keeps what names it', (_name, before, secret, after) => {
    expect(gone(`${before}${secret}${after}`)).toBe(`${before}${GONE}${after}`)
  })

  it.each(ORDINARY)('leaves %s alone', (_name, text) => {
    expect(gone(text)).toBe(text)
  })

  it('replaces a secret once when two patterns find it', () => {
    const token = 'gh' + 'p_' + fake(36)
    expect(gone(`token: ${token}`)).toBe(`token: ${GONE}`)
  })

  it('gets through long hostile text', () => {
    const seeds = [
      pem('BEGIN'),
      'eyJ' + 'a'.repeat(11) + '-',
      'token ' + ' '.repeat(40),
      'a://b:c',
      '?&',
      'password="\\"',
      "secret='",
      'a.a-',
      'SG.' + 'a'.repeat(17) + '-',
      'Bearer ',
      '1//',
      'x',
    ]
    const started = performance.now()
    for (const seed of seeds) gone(seed.repeat(Math.ceil(100_000 / seed.length)))
    expect(performance.now() - started).toBeLessThan(10_000)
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
    const key = [pem('BEGIN'), fake(64), pem('END')]
    const out = redactAddedLines([old, added, ...key, ''].join('\n'), `${old}\n`).split('\n')
    expect(out[0]).toBe(old)
    expect(out[1]).toBe(redactSecrets(added))
    expect(out[1]).not.toBe(added)
    expect(out.join('\n')).not.toContain(key[1])
  })
})
