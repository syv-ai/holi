import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const GATE_TIMEOUT_MS = 10_000
const SHELLS = { bash: runInBash, powershell: runInPowerShell }
const YES = 'Yes, go ahead'
const NO = 'No'

export default function askFirst(pi) {
  const { binDir, node, gates } = JSON.parse(readFileSync(join(HERE, 'gates.json'), 'utf8'))

  let lastQuestion = Promise.resolve()

  function ask(text, ctx) {
    const answer = lastQuestion.then(() => ctx.ui.select(text, [NO, YES], { signal: ctx.signal }))
    lastQuestion = answer.catch(() => {})
    return answer
  }

  pi.on('tool_call', async (event, ctx) => {
    const shell = Object.hasOwn(SHELLS, event.toolName) ? SHELLS[event.toolName] : null
    const call = {
      hook_event_name: 'PreToolUse',
      tool_name: shell === null ? event.toolName : 'Bash',
      tool_input: structuredClone(event.input),
    }
    const reached = gates.filter(({ matchers }) =>
      matchers.some((matcher) => new RegExp(`^(?:${matcher})$`).test(call.tool_name)),
    )
    let answered = false
    for (const gate of reached) {
      const block = (why) => ({ block: true, reason: `${why} ${gate.instead}` })
      const verdict = await judge(process.versions.bun ? node : process.execPath, gate, call)
      if (verdict === null) {
        if (shell !== null) return undefined
        return block('Holi could not check this call.')
      }
      if (verdict.decision === 'none') continue
      if (verdict.decision !== 'ask') return block(verdict.reason)
      if (ctx.hasUI !== true || ctx.mode !== 'tui') return block('Nobody can be asked here.')
      if ((await ask(question(verdict.reason, call, event), ctx)) !== YES)
        return block('The person did not say yes to this.')
      answered = true
    }
    if (answered && shell !== null && typeof call.tool_input.command === 'string')
      event.input.command = shell(binDir, call.tool_input.command)
    return undefined
  })
}

function question(reason, call, event) {
  const nested =
    event.parentToolCallId === undefined ? '' : `\n\n${JSON.stringify(call.tool_input)}`
  return `${reason}${nested}`.replace(/[^\P{C}\n]/gu, '\uFFFD')
}

function judge(node, { script }, call) {
  return new Promise((resolve) => {
    const child = spawn(node, [join(HERE, script)], {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: GATE_TIMEOUT_MS,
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

function runInBash(binDir, command) {
  const quoted = (text) => `'${text.replaceAll("'", `'\\''`)}'`
  const onPath =
    process.platform === 'win32'
      ? binDir
          .replaceAll('\\', '/')
          .replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`)
      : binDir
  return `export PATH=${quoted(onPath)}:"$PATH" HOLI_BIN=${quoted(join(binDir, 'holi'))}\n${command}`
}

function runInPowerShell(binDir, command) {
  const quoted = (text) => `'${text.replaceAll("'", "''")}'`
  return `$env:PATH = ${quoted(binDir + delimiter)} + $env:PATH; $env:HOLI_BIN = ${quoted(join(binDir, 'holi'))}\n${command}`
}
