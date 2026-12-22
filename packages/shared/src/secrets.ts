const KEY_WORD = [
  'pass(?:word|wd|phrase)',
  'pwd',
  'secret[ _-](?:access[ _-])?key',
  'secret',
  'token',
  'api[ _-]?key',
  'access[ _-]?key',
  'private[ _-]?key',
].join('|')

const SECRET_PATTERNS: Readonly<Record<string, RegExp>> = {
  privateKeyBlock:
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----/dg,
  dashedApiKey: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/dg,
  stripeKey: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/dg,
  githubToken: /\bgh[pousr]_[A-Za-z0-9]{16,}/dg,
  githubFineGrainedToken: /\bgithub_pat_[A-Za-z0-9_]{20,}/dg,
  gitlabToken: /\bglpat-[A-Za-z0-9_-]{20,}/dg,
  slackToken: /\b(?:xox[abeoprs]|xapp)-[A-Za-z0-9-]{10,}/dg,
  awsAccessKeyId: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg,
  npmToken: /\bnpm_[A-Za-z0-9]{36,}/dg,
  huggingFaceToken: /\bhf_[A-Za-z0-9]{30,}/dg,
  sendGridKey: /\bSG\.[A-Za-z0-9_-]{16,128}\.[A-Za-z0-9_-]{16,}/dg,
  googleApiKey: /\bAIza[A-Za-z0-9_-]{35,}/dg,
  googleAccessToken: /\bya29\.[A-Za-z0-9._~-]{16,}/dg,
  googleRefreshToken: /(?<![\w/.:-])1\/\/[A-Za-z0-9_-]{24,}/dg,
  jsonWebToken: /\beyJ[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,}/dg,
  bearerToken: /\b[Bb]earer[ \t]{1,8}(?<secret>[A-Za-z0-9._~+/=-]{20,})/dg,
  urlPassword: /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/@:]{1,256}:(?<secret>[^\s/@]{1,512})@/dgi,
  queryParameter: new RegExp(
    `[?&][A-Za-z0-9_.-]{0,64}?(?:${KEY_WORD})[A-Za-z0-9_-]{0,64}=(?<secret>[^&#\\s]+)`,
    'dgi',
  ),
  namedValue: new RegExp(
    `(?<![A-Za-z0-9_?&-])[A-Za-z0-9_-]{0,64}?(?:${KEY_WORD})(?:[_-][A-Za-z0-9_-]{0,64})?["']?[ \\t]{0,8}[:=][ \\t]{0,8}` +
      `(?:"(?<quoted>(?:\\\\.|[^"\\\\]){0,8192})"|'(?<singleQuoted>(?:\\\\.|[^'\\\\]){0,8192})'|["']?(?<secret>[^\\s"']\\S*))`,
    'dgi',
  ),
}

type Span = [number, number]

function secretSpans(text: string): Span[] {
  const spans: Span[] = []
  for (const pattern of Object.values(SECRET_PATTERNS)) {
    for (const match of text.matchAll(pattern)) {
      const indices = match.indices!
      const found = indices.groups === undefined ? [indices[0]] : Object.values(indices.groups)
      for (const span of found) {
        if (span !== undefined && span[1] > span[0]) spans.push(span)
      }
    }
  }
  return spans.sort((a, b) => a[0] - b[0] || b[1] - a[1])
}

export function replaceSecrets(text: string, mark: (secret: string) => string): string {
  let out = ''
  let at = 0
  let open: Span | undefined
  const close = (): void => {
    if (open === undefined) return
    out += text.slice(at, open[0]) + mark(text.slice(open[0], open[1]))
    at = open[1]
  }
  for (const span of secretSpans(text)) {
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
