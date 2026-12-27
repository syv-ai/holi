const PASSWORD_WORD = ['pass(?:word|wd|phrase)', 'pwd', 'adgangskode', 'kodeord'].join('|')
const KEY_WORD = [
  PASSWORD_WORD,
  'secret[ _-]?(?:access[ _-]?)?key',
  'secret',
  'token',
  '(?:api|access|private|account)[ _-]?key',
].join('|')

const NAME = `[A-Za-z0-9_-]{0,64}?(?:${KEY_WORD})(?:[_-][A-Za-z0-9_-]{0,64})?`

type Span = [number, number]

export interface TextView {
  text: string
  starts: number[]
  ends: number[]
}

interface ValueRule {
  pattern: RegExp
  rest: RegExp
  loose: (match: RegExpExecArray) => boolean
}

const PLACEHOLDER = /^(?:[~.]{0,2}\/|[A-Za-z]:\\|<|\$\{|\$\(|\{\{|=|>)/
const OPENING = /^[([*_`]+/
const CLOSING = ')]*_`.,;~'

function withoutClosing(value: string, closing = CLOSING): string {
  let end = value.length
  while (end > 0 && closing.includes(value[end - 1]!)) end--
  return value.slice(0, end)
}

const PLAIN_WORDS = '(?:\\p{L}+|\\d+)(?:[-_.](?:\\p{L}+|\\d+))*'
const DOCUMENT_PATH = new RegExp(
  `^(?:${PLAIN_WORDS}/)*${PLAIN_WORDS}\\.(?:md|pdf|docx|xlsx|pptx|csv|yaml|json)$`,
  'u',
)

const NAMES_PASSWORD = new RegExp(PASSWORD_WORD, 'i')

function looksLikeCredential(value: string, name: string): boolean {
  if (/[:=]$/.test(value)) return false
  const core = withoutClosing(value, `${CLOSING}:!?`)
  if (core.length < 6) return false
  if (/^[\p{L}'’-]+$/u.test(core)) return core.length >= 16
  if (/^[\d.,:%/+-]+$/.test(core)) return false
  if (/^[A-Za-z_$][\w$.]*\(/.test(core)) return false
  if (DOCUMENT_PATH.test(core)) return NAMES_PASSWORD.test(name)
  return true
}

function valueSpan(text: string, match: RegExpExecArray, rule: ValueRule): Span | undefined {
  const groups = match.indices!.groups!
  const quoted = groups['quoted'] ?? groups['singleQuoted']
  if (quoted !== undefined) return quoted
  const [start, shown] = groups['secret']!
  const from = OPENING.exec(match.groups!['secret']!)?.[0].length ?? 0
  const seen = text.slice(start + from, shown)
  if (PLACEHOLDER.test(seen) || /^[{[]/.test(seen)) return undefined
  if (rule.loose(match) && !looksLikeCredential(withoutClosing(seen), match[0])) return undefined
  rule.rest.lastIndex = shown
  const end = shown + (rule.rest.exec(text)?.[0].length ?? 0)
  return [start + from, start + from + withoutClosing(text.slice(start + from, end)).length]
}

const SECRET_SHAPES: Readonly<Record<string, RegExp>> = {
  privateKeyBlock:
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,16384}?-----END [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/dg,
  dashedApiKey: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/dg,
  stripeKey: /\b(?:(?:sk|rk)_(?:live|test)|whsec)_[A-Za-z0-9]{16,}/dg,
  githubToken: /\bgh[pousr]_[A-Za-z0-9]{16,}/dg,
  githubFineGrainedToken: /\bgithub_pat_[A-Za-z0-9_]{20,}/dg,
  gitlabToken: /\bgl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}/dg,
  slackToken: /\b(?:xox[abeoprs]|xapp)-[A-Za-z0-9-]{10,}/dg,
  slackWebhook: /\bhooks\.slack\.com\/services\/(?<secret>[A-Za-z0-9/]{20,})/dg,
  awsAccessKeyId: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg,
  npmToken: /\bnpm_[A-Za-z0-9]{36,}/dg,
  pypiToken: /\bpypi-[A-Za-z0-9_-]{32,}/dg,
  dockerToken: /\bdckr_pat_[A-Za-z0-9_-]{20,}/dg,
  huggingFaceToken: /\bhf_[A-Za-z0-9]{30,}/dg,
  sendGridKey: /\bSG\.[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{16,}/dg,
  notionToken: /\bntn_[A-Za-z0-9]{40,}/dg,
  linearKey: /\blin_api_[A-Za-z0-9]{32,}/dg,
  figmaToken: /\bfigd_[A-Za-z0-9_-]{32,}/dg,
  digitalOceanToken: /\bdop_v1_[a-f0-9]{64,}/dg,
  atlassianToken: /\bATATT3x[A-Za-z0-9_=-]{20,}/dg,
  shopifyToken: /\bshp(?:at|ca|pa|ss)_[A-Fa-f0-9]{32,}/dg,
  googleApiKey: /\bAIza[A-Za-z0-9_-]{35,}/dg,
  googleAccessToken: /\bya29\.[A-Za-z0-9._~-]{16,}/dg,
  googleRefreshToken: /(?<![\w/.:-])1\/\/[A-Za-z0-9_-]{24,}/dg,
  jsonWebToken: /\beyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,}/dg,
  bearerToken: /\b[Bb]earer[ \t]{1,8}(?<secret>[A-Za-z0-9._~+/=-]{20,})/dg,
  basicAuthorization:
    /\bAuthorization["']?[ \t]{0,8}[:=][ \t]{0,8}["']?Basic[ \t]{1,8}(?<secret>[A-Za-z0-9+/_=-]{8,})/dgi,
}

const VALUE_RULES: Readonly<Record<string, ValueRule>> = {
  queryParameter: {
    pattern: new RegExp(`[?&]${NAME}=(?=(?<secret>[^&#\\s]{1,512}))`, 'dgi'),
    rest: /[^&#\s]*/y,
    loose: () => true,
  },
  namedValue: {
    pattern: new RegExp(
      `(?<![\\p{L}0-9_?&-])${NAME}["'\`*_]{0,3}(?<lead>[ \\t]{0,40})(?:(?<assigned>=)|:[*_\`]{0,3})(?<gap>[ \\t]{0,40})` +
        `(?=(?:"(?<quoted>(?:\\\\.|[^"\\\\\\n]){0,8192})"|'(?<singleQuoted>(?:\\\\.|[^'\\\\\\n]){0,8192})'|["'\`*_]{0,3}(?<secret>[^\\s"']\\S{0,511})))`,
      'dgiu',
    ),
    rest: /\S*/y,
    loose: ({ groups }) =>
      groups!['assigned'] === undefined || groups!['lead'] !== '' || groups!['gap'] !== '',
  },
}

const wholeSpan = (match: RegExpExecArray): Span =>
  match.indices!.groups?.['secret'] ?? match.indices![0]!

function urlUserinfoSpans(text: string): Span[] {
  const spans: Span[] = []
  let searchFrom = 0
  while (true) {
    const delimiter = text.indexOf('://', searchFrom)
    if (delimiter < 0) return spans
    searchFrom = delimiter + 3
    let schemeStart = delimiter
    while (schemeStart > 0 && /[A-Za-z0-9+.-]/.test(text[schemeStart - 1]!)) schemeStart--
    if (schemeStart === delimiter || !/[A-Za-z]/.test(text[schemeStart]!)) continue
    if (schemeStart > 0 && /[\w+.-]/.test(text[schemeStart - 1]!)) continue
    let authorityEnd = delimiter + 3
    while (authorityEnd < text.length && !/[\s/]/.test(text[authorityEnd]!)) authorityEnd++
    const authority = text.slice(delimiter + 3, authorityEnd)
    const at = authority.lastIndexOf('@')
    if (at <= 0) continue
    const userinfoStart = delimiter + 3
    spans.push([userinfoStart, userinfoStart + at])
  }
}

export function replaceUrlUserinfo(
  text: string,
  mark: (userinfo: string, start: number) => string,
): string {
  let out = ''
  let at = 0
  for (const [start, end] of urlUserinfoSpans(text)) {
    out += text.slice(at, start) + mark(text.slice(start, end), start)
    at = end
  }
  return out + text.slice(at)
}

function secretSpans(text: string): Span[] {
  const spans: Span[] = urlUserinfoSpans(text).flatMap(([start, end]) => {
    const separator = text.indexOf(':', start)
    return separator >= 0 && separator + 1 < end ? [[separator + 1, end] as Span] : []
  })
  for (const pattern of Object.values(SECRET_SHAPES)) {
    for (const match of text.matchAll(pattern)) spans.push(wholeSpan(match))
  }
  for (const rule of Object.values(VALUE_RULES)) {
    rule.pattern.lastIndex = 0
    for (let match = rule.pattern.exec(text); match !== null; match = rule.pattern.exec(text)) {
      const span = valueSpan(text, match, rule)
      if (span === undefined || span[1] <= span[0]) continue
      spans.push(span)
      rule.pattern.lastIndex = Math.max(rule.pattern.lastIndex, span[1])
    }
  }
  return spans
}

export function replaceSecrets(
  text: string,
  mark: (secret: string, start: number) => string,
  views?: readonly TextView[],
  scope: 'all' | 'privateKeys' = 'all',
): string {
  const detect =
    scope === 'all'
      ? secretSpans
      : (value: string) => Array.from(value.matchAll(SECRET_SHAPES['privateKeyBlock']!), wholeSpan)
  const spans =
    views?.flatMap(({ text: seen, starts, ends }) =>
      detect(seen).map(([start, end]): Span => [starts[start]!, ends[end - 1]!]),
    ) ?? detect(text)
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  let out = ''
  let at = 0
  let open: Span | undefined
  const close = (): void => {
    if (open === undefined) return
    out += text.slice(at, open[0]) + mark(text.slice(open[0], open[1]), open[0])
    at = open[1]
  }
  for (const span of spans) {
    if (open !== undefined && span[0] <= open[1]) {
      open[1] = Math.max(open[1], span[1])
      continue
    }
    close()
    open = [span[0], span[1]]
  }
  close()
  return out + text.slice(at)
}
