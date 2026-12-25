import { spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const TIMEOUT_MS = 10_000
const SHELLS = ['bash', 'powershell']
const SHORTENED = /^mcp__.{50}_[0-9a-f]{8}$/
const UNCLEAR_NAME =
  'Pi shortened the name of this tool, so Holi cannot tell whether it sends something. Check it before allowing.'
const NOT_PLAIN =
  'Holi asks about one plain `holi` command at a time. Run it in bash as a call of its own, with nothing before or after it, every word written out, and any text in a here-document with a quoted tag. Otherwise leave it to the person.'
const NO_WORD = /^(?:#[^\n]*|2>(?:&1|\/dev\/null)(?=[ \t\n]|$))/
const LINES_AROUND_THE_QUESTION = 11
const DOOR = Symbol.for('holi.asks-first')

export default function askFirst(pi) {
  const { node, gates } = JSON.parse(readFileSync(join(HERE, 'gates.json'), 'utf8'))
  const holi = doorToHoli()

  let lastQuestion = Promise.resolve()

  async function saysYes(shown, reason, ctx) {
    const code = String(randomInt(1000, 10_000))
    const text = question(shown, reason, code)
    if (text === null) return null
    const answer = await ctx.ui.input(text, undefined, { signal: ctx.signal })
    return typeof answer === 'string' && answer.trim() === code
  }

  function ask(...args) {
    const answer = lastQuestion.then(() => saysYes(...args))
    lastQuestion = answer.catch(() => {})
    return answer
  }

  pi.on('tool_call', async (event, ctx) => {
    const isShell = SHELLS.includes(event.toolName)
    const call = {
      hook_event_name: 'PreToolUse',
      tool_name: isShell ? 'Bash' : event.toolName,
      tool_input: structuredClone(event.input),
    }
    const reached = gates.filter(({ matchers }) =>
      matchers.some((matcher) => new RegExp(`^(?:${matcher})$`).test(call.tool_name)),
    )
    let answered = null
    for (const gate of reached) {
      const block = (why) => ({ block: true, reason: `${why} ${gate.instead}` })
      const verdict = await judge(process.versions.bun ? node : process.execPath, gate, call)
      if (verdict === null) {
        if (isShell) return undefined
        return block('Holi could not check this call.')
      }
      const unclear = verdict.decision === 'none' && SHORTENED.test(call.tool_name)
      if (verdict.decision === 'none' && !unclear) continue
      if (verdict.decision === 'deny') return block(verdict.reason)
      if (ctx.hasUI !== true || ctx.mode !== 'tui') return block('Nobody can be asked here.')
      const command = event.toolName === 'bash' ? readPlain(call.tool_input.command) : null
      if (isShell && command === null) return { block: true, reason: NOT_PLAIN }
      const yes = await ask(
        command ?? argumentsOf(call),
        unclear ? UNCLEAR_NAME : verdict.reason,
        ctx,
      )
      if (yes === null)
        return block(
          'The question does not fit in this terminal window, so nobody was asked. The person can make the window larger.',
        )
      if (!yes) return block('The person did not say yes to this.')
      answered = { gate, command }
    }
    if (answered?.command) {
      const { argv, body } = answered.command
      const answer = await holi({ argv: argv.slice(1), stdin: body })
      if (answer === null)
        return { block: true, reason: `Holi did not take the answer. ${answered.gate.instead}` }
      event.input.command = `HOLI_ANSWER=${answer} ${call.tool_input.command.trimStart()}`
    }
    return undefined
  })
}

function doorToHoli() {
  const { HOLI_ASK_URL: url, HOLI_ASK_TOKEN: token } = process.env
  delete process.env.HOLI_ASK_URL
  delete process.env.HOLI_ASK_TOKEN
  if (url && token) globalThis[DOOR] = (command) => post(url, token, command)
  return globalThis[DOOR] ?? (async () => null)
}

function post(url, token, command) {
  return new Promise((resolve) => {
    const req = request(
      url,
      { method: 'POST', headers: { 'x-holi-plugin-token': token }, timeout: TIMEOUT_MS },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', () => resolve(null))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          resolve(res.statusCode === 200 && /^[0-9a-f]{32}$/.test(text) ? text : null)
        })
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
    req.end(JSON.stringify(command))
  })
}

function readPlain(given) {
  if (typeof given !== 'string') return null
  const text = given.trimStart()
  const argv = []
  let word = null
  let tag = null
  let at = 0
  const endWord = () => {
    if (word !== null) argv.push(word)
    word = null
  }
  while (at < text.length && text[at] !== '\n') {
    const rest = text.slice(at)
    const between = word === null
    let part = /^\\\n/.exec(rest) ?? (between ? NO_WORD.exec(rest) : null)
    if (part !== null) {
      at += part[0].length
      continue
    }
    if ((part = /^[ \t]+/.exec(rest))) endWord()
    else if (between && tag === null && (part = /^<<(['"])([\w.-]+)\1(?=[ \t\n]|$)/.exec(rest)))
      tag = part[2]
    else if ((part = /^'([^']*)'|^"([^"$`\\]*)"|^([\p{L}\p{N}@._+:/,=%-]+)/u.exec(rest)))
      word = (word ?? '') + (part[1] ?? part[2] ?? part[3])
    else return null
    at += part[0].length
  }
  endWord()
  if (argv[0] !== 'holi') return null
  const lines = text.slice(at + 1).split('\n')
  const end = tag === null ? -1 : lines.indexOf(tag)
  if (tag !== null && end < 0) return null
  if (lines.slice(end + 1).some((line) => /[^ \t]/.test(line))) return null
  const body = lines.slice(0, Math.max(end, 0)).map((line) => `${line}\n`)
  return { argv, head: text.slice(0, at), body: body.join('') }
}

function argumentsOf({ tool_name, tool_input }) {
  const given = Object.entries(tool_input ?? {}).map(
    ([name, value]) => `${name}: ${JSON.stringify(value)}`,
  )
  const longest = given.reduce((a, b) => (b.length > a.length ? b : a), '')
  return {
    head: [tool_name, ...given.filter((one) => one !== longest)].join('\n'),
    body: longest,
  }
}

function question({ head, body }, reason, code) {
  const width = Math.max(20, (process.stdout.columns ?? 80) - 2)
  const room = (process.stdout.rows ?? 24) - LINES_AROUND_THE_QUESTION
  const above = fold(head, width)
  const below = [
    '',
    ...fold(reason, width),
    '',
    ...fold(`To go ahead, type ${code} and press Enter. Anything else is a no.`, width),
  ]
  const text = body === '' ? [] : fold(body.replace(/\n$/, ''), width - 2).map((l) => `| ${l}`)
  const left = room - above.length - below.length
  if (left < Math.min(text.length, 2)) return null
  const shown = text.length <= left ? text : text.slice(0, left - 1)
  const cut = text.length - shown.length
  const note = cut === 0 ? [] : [`[${cut} of ${text.length} lines of this text are not shown]`]
  return [...above, ...shown, ...note, ...below].join('\n')
}

function fold(text, width) {
  const cells = (char) => (char.codePointAt(0) < 0x1100 ? 1 : 2)
  return visible(text)
    .split('\n')
    .flatMap((line) => {
      const lines = []
      let current = ''
      let used = 0
      for (const piece of line.match(/ +|[^ ]+/g) ?? []) {
        const size = [...piece].reduce((sum, char) => sum + cells(char), 0)
        if (used > 0 && used + size > width) {
          lines.push(current)
          current = ''
          used = 0
        }
        for (const char of piece) {
          if (used + cells(char) > width) {
            lines.push(current)
            current = ''
            used = 0
          }
          current += char
          used += cells(char)
        }
      }
      return [...lines, current]
    })
}

function visible(text) {
  return text.replace(
    /[^\P{C}\n]|[\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu,
    (char) => `\\u{${char.codePointAt(0).toString(16)}}`,
  )
}

function judge(node, { script }, call) {
  return new Promise((resolve) => {
    const child = spawn(node, [join(HERE, script)], {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: TIMEOUT_MS,
      windowsHide: true,
    })
    const chunks = []
    child.stdout.on('data', (chunk) => chunks.push(chunk))
    child.stdin.on('error', () => {})
    child.on('error', () => resolve(null))
    child.on('close', (code) => resolve(code === 0 ? verdictIn(Buffer.concat(chunks)) : null))
    child.stdin.end(JSON.stringify(call))
  })
}

function verdictIn(output) {
  const text = output.toString('utf8').trim()
  if (text === '') return { decision: 'none' }
  try {
    const { permissionDecision, permissionDecisionReason } = JSON.parse(text).hookSpecificOutput
    if (!['ask', 'deny'].includes(permissionDecision)) return null
    return { decision: permissionDecision, reason: String(permissionDecisionReason) }
  } catch {
    return null
  }
}
