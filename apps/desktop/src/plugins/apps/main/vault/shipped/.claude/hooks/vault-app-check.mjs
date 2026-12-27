#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { Script } from 'node:vm'

const ERROR = 'x'
const NOTE = '-'

function main(payload) {
  const filePath = payload?.tool_input?.file_path
  if (typeof filePath !== 'string') return []

  const cwd = typeof payload?.cwd === 'string' ? payload.cwd.replace(/[/\\]+$/, '') : ''
  const inVault = cwd !== '' && (filePath.startsWith(`${cwd}/`) || filePath.startsWith(`${cwd}\\`))
  const base = inVault ? cwd.length + 1 : 0
  const rel = filePath.slice(base)
  const match = /(?:^|[/\\])([^/\\]+\.app)[/\\]/.exec(rel)
  if (match === null) return []
  const bundleEnd = base + match.index + match[0].length - 1
  const appDir = filePath.slice(0, bundleEnd)
  const bundle = inVault ? appDir.slice(base) : match[1]
  if (/^(\.claude|memory)[/\\]/.test(bundle)) return []

  if (/^data[/\\][^/\\]+[/\\][^/\\]+\.json$/.test(filePath.slice(bundleEnd + 1))) {
    return record(inVault ? rel : filePath)
  }

  const source = readFileSync(filePath, 'utf8')
  const ext = extname(filePath).toLowerCase()

  return [
    ...unbuildable(ext),
    ...syntax(source, ext),
    ...boundaries(source, ext),
    ...registration(appDir, bundle),
  ]
}

function unbuildable(ext) {
  if (!['.ts', '.tsx', '.jsx'].includes(ext)) return []
  return [
    [
      ERROR,
      `a ${ext} file cannot run here: there is no bundler and no build step, so ` +
        `the browser is handed this file verbatim. Write plain .js and plain DOM.`,
    ],
  ]
}

function syntax(source, ext) {
  if (ext === '.js' || ext === '.mjs') return check(source, 0)
  if (ext !== '.html' && ext !== '.htm') return []

  const found = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m
  while ((m = re.exec(source)) !== null) {
    const [, attrs, body] = m
    if (/\bsrc\s*=/i.test(attrs)) continue
    if (/\btype\s*=\s*["']?(?!module|text\/javascript|application\/javascript)/i.test(attrs))
      continue
    const before = source.slice(0, m.index + m[0].indexOf(body))
    found.push(...check(body, before.split('\n').length - 1))
  }
  return found
}

function check(source, lineOffset) {
  const error = parse(source)
  if (error === null) return []
  if (looksLikeModule(source)) {
    const asScript = source
      .replace(/^\s*import\s[^\n]*$/gm, '')
      .replace(/^(\s*)export\s+default\s+/gm, '$1')
      .replace(/^(\s*)export\s+/gm, '$1')
    const still = parse(asScript)
    if (still === null) return []
    return [format(still, lineOffset)]
  }
  return [format(error, lineOffset)]
}

function looksLikeModule(source) {
  return /^\s*(?:import\s|export\s|export\{)/m.test(source)
}

function parse(source) {
  try {
    new Script(source)
    return null
  } catch (error) {
    return error
  }
}

function format(error, lineOffset) {
  const message = String(error?.message ?? error)
  const at = /:(\d+)$/.exec(String(error?.stack ?? '').split('\n')[0] ?? '')
  const line = at === null ? null : Number(at[1]) + lineOffset
  return [ERROR, `SyntaxError${line === null ? '' : ` at line ${line}`}: ${message}`]
}

function boundaries(source, ext) {
  const found = []
  const code = ext === '.css' ? '' : stripComments(source)

  if (/\b(?:local|session)Storage\b/.test(code)) {
    found.push([
      ERROR,
      'localStorage and sessionStorage THROW in an app: the page has an opaque ' +
        'origin, so there is no storage to reach. Derive the view from the vault ' +
        'on every load instead.',
    ])
  }
  if (/\bholi\s*\.\s*data\b/.test(code)) {
    found.push([
      ERROR,
      'there is no holi.data: an app keeps its records with holi.store(collection).',
    ])
  }
  if (
    /\bholi\s*\.\s*docs\s*\.\s*(?:create|update|delete|save)\b/.test(code) ||
    /\bholi\s*\.\s*tasks\s*\.\s*(?:write|delete|save)\b/.test(code)
  ) {
    found.push([
      ERROR,
      'no such write. An app writes a note with holi.docs.write(path, text, base), ' +
        'a task with holi.tasks.create, holi.tasks.update and holi.tasks.complete ' +
        '(only while the Tasks plugin is on), ' +
        'and its own records with holi.store. It deletes and moves nothing.',
    ])
  }
  if (/<form\b/i.test(code) || /createElement\(\s*["']form["']/.test(code)) {
    found.push([
      ERROR,
      'a form never submits in an app: the frame is sandboxed without forms, so ' +
        'submission is blocked before a submit handler runs, and nothing happens. ' +
        'Handle the button click, and Enter as a keydown on the input, instead.',
    ])
  }
  const dialog =
    /(?<![\w$.]|function\s+)(?:(?:window|self|globalThis)\.)?(alert|confirm|prompt)\s*\((?![^()]*\)\s*\{)/.exec(
      code,
    )
  if (dialog !== null) {
    found.push([
      ERROR,
      `${dialog[1]}() does nothing in an app: the frame is sandboxed without pop-up ` +
        'dialogs, so it returns at once (confirm as no, prompt as nothing) and shows ' +
        'nothing. Ask in the page instead, such as a "Delete this note?" row with ' +
        'Delete and Cancel.',
    ])
  }
  if (/<script[^>]*\bsrc\s*=\s*["'][^"']*(?:holi|bridge)[^"']*["']/i.test(source)) {
    found.push([
      ERROR,
      'do not add a script tag for the bridge: window.holi is injected when the ' +
        'page is served, and a hand-added one overwrites it with nothing.',
    ])
  }

  const colour = /(?<![\w&])#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i.exec(ext === '.css' ? source : code)
  if (colour !== null) {
    found.push([
      NOTE,
      `hard-coded colour ${colour[0]} — use the theme tokens (var(--foreground), ` +
        `var(--background), var(--brand) for text, var(--primary) for fills, …) so the app follows whatever ` +
        `palette this vault has chosen.`,
    ])
  }
  return found
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function registration(appDir, bundle) {
  if (!existsSync(join(appDir, 'index.html'))) return []
  if (existsSync(join(appDir, 'app.yaml'))) return []
  return [
    [
      ERROR,
      `${bundle} has no app.yaml, so it is not finished and will not open. Write ` +
        `one (an empty file is enough), or run \`holi apps init ${bundle}\`. Write ` +
        `it LAST: it is what finishes the app.`,
    ],
  ]
}

function record(path) {
  const bin = process.env.HOLI_BIN
  if (!bin) return []
  const run = spawnSync(bin, ['store', 'check', path], { encoding: 'utf8', timeout: 5000 })
  if (run.error || run.status !== 0 || typeof run.stdout !== 'string') {
    return [[ERROR, `${path}: holi store check could not run; check that HOLI_BIN points to the Holi CLI.`]]
  }
  return run.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => [ERROR, `${path}: ${line}`])
}

function readStdin() {
  return new Promise((resolve) => {
    let text = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => (text += chunk))
    process.stdin.on('end', () => resolve(text))
    process.stdin.on('error', () => resolve(''))
  })
}

const raw = await readStdin()
let findings = []
try {
  findings = main(JSON.parse(raw))
} catch {
  findings = []
}

if (findings.length > 0) {
  const lines = findings.map(([mark, text]) => `  ${mark} ${text}`).join('\n')
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: `vault-app check:\n${lines}`,
      },
    }),
  )
}
process.exit(0)
