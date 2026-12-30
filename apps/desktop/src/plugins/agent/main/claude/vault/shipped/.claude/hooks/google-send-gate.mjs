#!/usr/bin/env node
// holi-revision: 37

import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

let report = null

function decide(decision, reason) {
  const answer = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  })
  return new Promise(() => {
    const answered = () => process.stdout.write(answer, () => process.exit(0))
    if (report === null) answered()
    else process.stderr.write(`holi-google-send-gate: ${JSON.stringify(report)}\n`, answered)
  })
}

const ask = (reason) => decide('ask', reason)
const pass = () => process.exit(0)

function readStdin() {
  return new Promise((resolve) => {
    let text = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => (text += chunk))
    process.stdin.on('end', () => resolve(text))
    process.stdin.on('error', () => resolve(''))
  })
}

function audienceOf(command, verb) {
  if (/--draft\b/.test(command)) {
    const generic = /(?:^|[\s;&|])holi\s+mail\s+send\b/i.test(command)
    return generic
      ? 'It sends a draft that already exists. The recipients are in the draft rather than in this command, so open it in Drafts if you want to check them.'
      : 'It sends a draft that already exists in Gmail. The recipients are in the draft rather than in this command, so open it in Drafts if you want to check them.'
  }
  if (verb === 'reply') {
    return /--all\b/.test(command)
      ? 'It goes to everyone on the thread (--all). Holi works the recipients out ' +
          'from the thread, so they are not visible in this command.'
      : 'It goes to the sender of the thread. Holi works that out from the thread, ' +
          'so the recipient is not visible in this command.'
  }
  const words = asTheShellReads(command.split('<<')[0] ?? '').split(/[\s|;&()]+/).filter(Boolean)
  const recipients = []
  for (let i = 0; i < words.length; i++) {
    const option = /^--(to|cc|bcc)(?:=(.*))?$/.exec(words[i])
    if (option !== null) {
      const value = option[2] ?? words[++i] ?? ''
      if (value) recipients.push(value.replaceAll('\uE000', ' '))
      continue
    }
    if (/^--(?:draft|subject|at|zone|account|provider|body|attach)$/.test(words[i])) i++
  }
  const uniqueRecipients = [...new Set(recipients)]
  if (uniqueRecipients.length === 0) {
    return 'Holi could not read the recipients out of this command, so check it before allowing.'
  }
  return `It goes to: ${uniqueRecipients.join(', ')}.`
}

const attachmentsOf = (command) => {
  const safeCommand = command.replace(/[\uE000\uE100\uE101]/g, (char) => `%${char.charCodeAt(0)}%`)
  const words = asTheShellReads(safeCommand.split('<<')[0] ?? '')
  const tokens = words.split(/[\s|;&()]+/).filter(Boolean)
  const paths = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ''
    if (token === '--attach') {
      if (tokens[i + 1]) paths.push(tokens[++i].replaceAll('\uE000', ' ').replace(/\uE100(\d+)\uE101/g, (_, code) => String.fromCharCode(Number(code))).replace(/%(57344|57600|57601)%/g, (_, code) => String.fromCharCode(Number(code))))
    } else if (token.startsWith('--attach=')) {
      paths.push(token.slice('--attach='.length).replaceAll('\uE000', ' ').replace(/\uE100(\d+)\uE101/g, (_, code) => String.fromCharCode(Number(code))).replace(/%(57344|57600|57601)%/g, (_, code) => String.fromCharCode(Number(code))))
    }
  }
  return paths.length ? ` It attaches: ${paths.join(', ')}.` : ''
}

const UNREADABLE_SCHEDULE =
  'This sends mail from your account, now or at a later time: Holi could not read out of ' +
  'this command with certainty whether it sends a draft at once or schedules one, nor the ' +
  'time, the time zone and the recipients, so it shows none of them. Allow it only if you ' +
  'know exactly what it sends, to whom and when. Holi asks every time, even if you have ' +
  'allowed this command before.'

const NOT_PLAIN =
  ' This is not one plain Holi send command written out in full, so Holi cannot ' +
  'tell whether it sends the mail now or schedules it for a later time, and what is shown ' +
  'here may not be everything it does.'

const SHOWN = ['draft', 'to', 'cc', 'bcc', 'subject', 'attach']
const BESIDE_A_DRAFT = SHOWN.slice(1)

const DRAFT_AND_MORE =
  'It names a draft that already exists in Gmail and also recipients, a subject, a message ' +
  'text or attachments of its own, so Holi cannot tell from this command who gets the mail ' +
  'or what it says. Check it before allowing.'

const PLAIN_CHAR = /[\p{L}\p{N}@._+:/,=%-]/u
const HARMLESS_REDIRECT = /^2>(?:&1|\/dev\/null)(?=[ \t\n]|$)/
const HERE_TAG = /^<<(-?)[ \t]*(?:'([\w.-]+)'|"([\w.-]+)"|\\([\w.-]+)|([\w.-]+))(?=[ \t\n]|$)/
const SEND_OPTIONS = {"values":["to","subject","draft","at","zone","fingerprint","account","body"],"many":["attach","cc","bcc"],"flags":["replace"]}
const MAIL_OPTIONS = { values: ['subject','draft','review','provider','account','body'], many: ['to','cc'], flags: [] }
const EVERY_COMMAND = { values: ['vault', 'fields'], flags: ['json'] }

function literalSend(command) {
  const words = []
  let word = null
  let here = null
  let i = 0
  for (; i < command.length && command[i] !== '\n'; ) {
    const c = command[i]
    const rest = command.slice(i)
    if (c === ' ' || c === '\t') {
      if (word !== null) words.push(word)
      word = null
      i++
    } else if (c === '\\' && command[i + 1] === '\n') {
      i += 2
    } else if (word === null && c === '#') {
      const end = command.indexOf('\n', i)
      i = end < 0 ? command.length : end
    } else if (word === null && HARMLESS_REDIRECT.test(rest)) {
      i += HARMLESS_REDIRECT.exec(rest)[0].length
    } else if (word === null && c === '<') {
      const tag = HERE_TAG.exec(rest)
      if (tag === null || here !== null) return null
      here = { dash: tag[1] === '-', tag: tag[2] ?? tag[3] ?? tag[4] ?? tag[5], expands: tag[5] !== undefined }
      i += tag[0].length
    } else if (c === "'" || c === '"') {
      const end = command.indexOf(c, i + 1)
      if (end < 0) return null
      const text = command.slice(i + 1, end)
      if (/[\p{Cc}\p{Cf}\uE000\uE100\uE101]/u.test(text) || (c === '"' && /[$`\\]/.test(text))) return null
      word = (word ?? '') + text
      i = end + 1
    } else if (PLAIN_CHAR.test(c) && !(word === null && c === '=')) {
      word = (word ?? '') + c
      i++
    } else {
      return null
    }
  }
  if (word !== null) words.push(word)
  const after = command.slice(i + 1)
  if (here === null) {
    if (after.trim() !== '') return null
  } else {
    const lines = after.split('\n')
    const close = lines.findIndex((line) => (here.dash ? line.replace(/^\t+/, '') : line) === here.tag)
    if (close < 0 || lines.slice(close + 1).join('').trim() !== '') return null
    if (here.expands && /[`$\\]/.test(after)) return null
  }
  if (words[0] !== 'holi' || !((words[1] === 'google' && words[2] === 'send') || (words[1] === 'mail' && words[2] === 'send'))) return null
  const options = optionsIn(words.slice(3), words[1] === 'mail')
  return options === null ? null : { options, body: here !== null }
}

function optionsIn(words, generic) {
  const table = generic ? MAIL_OPTIONS : SEND_OPTIONS
  const options = {}
  for (let i = 0; i < words.length; i++) {
    const option = /^--([A-Za-z][A-Za-z0-9-]*)(?:=(.*))?$/s.exec(words[i])
    if (option === null) return null
    const [, name, inline] = option
    const many = table.many.includes(name)
    if (table.flags.includes(name) || EVERY_COMMAND.flags.includes(name)) {
      if (inline !== undefined || Object.hasOwn(options, name)) return null
      options[name] = []
      continue
    }
    if (!many && !table.values.includes(name) && !EVERY_COMMAND.values.includes(name)) return null
    if (!many && Object.hasOwn(options, name)) return null
    const value = inline ?? words[++i] ?? ''
    if (value === '' || value.startsWith('-')) return null
    options[name] = [...(options[name] ?? []), value]
  }
  return options
}

const SCHEDULE_VALUE = /^[A-Za-z0-9@._+:\/,-]+$/

const SCHEDULES = ['draft', 'fingerprint', 'account', 'at', 'zone', 'to', 'cc', 'bcc', 'replace']

function scheduleIn({ options, body }) {
  if (body || Object.keys(options).some((name) => !SCHEDULES.includes(name))) return null
  const read = {
    draft: [],
    fingerprint: [],
    account: [],
    at: [],
    zone: [],
    to: [],
    cc: [],
    bcc: [],
    ...options,
  }
  const replace = Object.hasOwn(options, 'replace')
  for (const name of SCHEDULES.slice(0, -1))
    if (read[name].some((value) => !(name === 'at' ? /^[0-9T: -]+$/ : SCHEDULE_VALUE).test(value))) return null
  const { draft, fingerprint, account, at, zone, to, cc, bcc } = read
  if (
    draft.length !== 1 ||
    fingerprint.length !== 1 ||
    account.length !== 1 ||
    at.length !== 1 ||
    zone.length !== 1 ||
    to.length > 1
  )
    return null
  const when = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(at[0])
  if (when === null) return null
  const day = new Date(Date.UTC(Number(when[1]), Number(when[2]) - 1, Number(when[3])))
  if (
    day.getUTCMonth() !== Number(when[2]) - 1 ||
    day.getUTCDate() !== Number(when[3]) ||
    Number(when[4]) > 23 ||
    Number(when[5]) > 59
  )
    return null
  const listed = (values) => values.flatMap((value) => value.split(',')).filter(Boolean)
  const audience = [['To', listed(to)], ['Cc', listed(cc)], ['Bcc', listed(bcc)]]
    .filter(([, people]) => people.length > 0)
    .map(([label, people]) => `${label}: ${people.join(', ')}`)
  if (audience.length === 0) return null
  return {
    at: `${when[1]}-${when[2]}-${when[3]}T${when[4]}:${when[5]}`,
    day,
    time: `${when[4]}:${when[5]}`,
    zone: zone[0],
    audience,
    replace,
    draft: draft[0],
    fingerprint: fingerprint[0],
    account: account[0],
    to: listed(to),
    cc: listed(cc),
    bcc: listed(bcc),
  }
}

function schedulePrompt(schedule) {
  if (schedule === null) {
    report = { kind: 'unreadable' }
    return UNREADABLE_SCHEDULE
  }
  const { at, zone, replace, draft, fingerprint, account, to, cc, bcc } = schedule
  report = {
    kind: 'schedule',
    at,
    zone,
    replace,
    draft,
    fingerprint,
    account,
    to,
    cc,
    bcc,
    subject: null,
    attachments: [],
  }
  const date = schedule.day.toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return (
    `This schedules draft ${schedule.draft} to be sent from account ${schedule.account} ` +
    `on ${date} at ${schedule.time}, ${schedule.zone} time. ` +
    `${schedule.audience.join('. ')}. Reviewed draft fingerprint: ${schedule.fingerprint}. ` +
    (schedule.replace ? 'It replaces the time this draft is already scheduled for. ' : '') +
    "Holi refuses it unless these are the draft's recipients and this computer's time zone. " +
    'It goes out only while Holi is running and online on this computer: a missed time is ' +
    'held for you and never sent late, and a draft that changes before then is held too. ' +
    'You can cancel it in Mail, under Scheduled, until it goes out. Holi asks every time, ' +
    'even if you have allowed this command before.'
  )
}

const TEXT_ON_STDIN = ' The message text is on stdin and is not shown here.'
const TEXT_IN_DRAFT = ' The message text is in the draft and is not shown here.'

const SENDS_MAIL = (audience, text = TEXT_ON_STDIN) =>
  `This sends mail from your account. ${audience} ` +
  'It cannot be recalled, so Holi asks every time — even if you have allowed ' +
  `this command before.${text}`

function plainAudience(options, generic) {
  const attached = options.attach ?? []
  const attachments = attached.length ? ` It attaches: ${attached.join(', ')}.` : ''
  if (Object.hasOwn(options, 'draft')) {
    const target = [
      ...(options.provider ?? []).map((value) => `provider ${value}`),
      ...(options.account ?? []).map((value) => `account ${value}`),
      ...(options.review ?? []).map((value) => `review ${value}`),
      ...(options.fingerprint ?? []).map((value) => `fingerprint ${value}`),
    ]
    return (
      (generic
        ? 'It sends a draft that already exists. The recipients are in the draft rather than in this command, so open it in Drafts if you want to check them.'
        : 'It sends a draft that already exists in Gmail. The recipients are in the draft rather than in this command, so open it in Drafts if you want to check them.') +
      (target.length ? ` It uses ${target.join(', ')}.` : '') +
      attachments
    )
  }
  const recipients = ['to', 'cc', 'bcc'].flatMap((name) => options[name] ?? [])
  const target = [
    ...(options.provider ?? []).map((value) => `provider ${value}`),
    ...(options.account ?? []).map((value) => `account ${value}`),
    ...(options.review ?? []).map((value) => `review ${value}`),
    ...(options.fingerprint ?? []).map((value) => `fingerprint ${value}`),
  ]
  return (
    (recipients.length === 0
      ? 'Holi could not read the recipients out of this command, so check it before allowing.'
      : `It goes to: ${recipients.join(', ')}.`) +
    (target.length ? ` It uses ${target.join(', ')}.` : '') +
    attachments
  )
}

const MAIL_PROMPT = (command, _next, verb) => {
  if (verb !== 'send') return SENDS_MAIL(`${audienceOf(command, verb)}${attachmentsOf(command)}`)
  const plain = literalSend(command)
  if (plain === null) {
    const seen = asTheShellReads(command).split(/[\s|;&()\uE000]+/)
    if (seen.some((word) => /^--(?:at|zone|replace)(?:=|$)/.test(word))) return schedulePrompt(null)
    report = { kind: 'send-or-schedule' }
    return SENDS_MAIL(`${audienceOf(command, verb)}${attachmentsOf(command)}`) + NOT_PLAIN
  }
  const { options } = plain
  const generic = /(?:^|[\s;&|])holi\s+mail\s+send\b/i.test(command)
  if (['at', 'zone', 'replace'].some((name) => Object.hasOwn(options, name)))
    return schedulePrompt(scheduleIn(plain))
  const drafted = Object.hasOwn(options, 'draft')
  const addresses = (name) => (options[name] ?? []).flatMap((value) => value.split(',')).map((address) => address.trim()).filter(Boolean)
  const shown = generic
    ? [...SHOWN, 'provider', 'account', 'review']
    : [...SHOWN, 'fingerprint', 'account']
  if (Object.keys(options).some((name) => !shown.includes(name)) || !(drafted || addresses('to').length > 0)) {
    report = { kind: 'send-or-schedule' }
    return SENDS_MAIL(`${audienceOf(command, verb)}${attachmentsOf(command)}`) + NOT_PLAIN
  }
  if (drafted && (plain.body || BESIDE_A_DRAFT.some((name) => Object.hasOwn(options, name)))) {
    report = { kind: 'send-or-schedule' }
    return SENDS_MAIL(DRAFT_AND_MORE, '')
  }
  report = {
    kind: 'send',
    draft: options.draft?.[0] ?? null,
    account: options.account?.[0] ?? null,
    fingerprint: options.fingerprint?.[0] ?? null,
    to: addresses('to'),
    cc: addresses('cc'),
    bcc: addresses('bcc'),
    subject: options.subject?.[0] ?? null,
    attachments: options.attach ?? [],
  }
  return SENDS_MAIL(plainAudience(options, generic), drafted ? TEXT_IN_DRAFT : TEXT_ON_STDIN)
}

const REACHES_A_HUMAN = {
  send: MAIL_PROMPT,
  reply: MAIL_PROMPT,
  respond: () =>
    'This answers a calendar invitation from your account, and Google tells the ' +
    'organizer, with any --comment in the command. Holi asks every time — even if ' +
    'you have allowed this command before.',
  api: (_command, method) =>
    method.toUpperCase() === 'GET'
      ? null
      : `This calls Google's API directly (${method || 'no method'}). Holi cannot tell ` +
        'from the command whether it reaches someone (sending mail, changing an event ' +
        'other people are invited to), so it asks for every call that is not a GET. ' +
        'Any body is on stdin and is not shown here. Holi refuses permanent deletes ' +
        'itself, whatever you answer.',
}

function asTheShellReads(command) {
  let out = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === '\\') {
      const next = command[++i]
      if (next !== undefined && next !== '\n') out += /[;|&()<>\t\r]/.test(next) ? `\uE100${next.charCodeAt(0)}\uE101` : next === ' ' ? '\uE000' : next
    } else if (c === '$' && command[i + 1] === "'") {
      i += 2
      while (i < command.length && command[i] !== "'") {
        if (command[i] === '\\' && i + 1 < command.length) {
          const [char, used] = ansiEscape(command, i + 1)
          out += /[\t\r\n;|&()<>]/.test(char) ? `\uE100${char.charCodeAt(0)}\uE101` : char === ' ' ? '\uE000' : char
          i += used + 1
        } else {
          const char = command[i++]
          out += char === ' ' ? '\uE000' : /[\t\r\n;|&()<>]/.test(char) ? `\uE100${char.charCodeAt(0)}\uE101` : char
        }
      }
    } else if (c === "'") {
      const end = command.indexOf("'", i + 1)
      out += (end < 0 ? command.slice(i + 1) : command.slice(i + 1, end)).replace(/ /g, '\uE000').replace(/[\t\r\n;|&()<>]/g, (x) => `\uE100${x.charCodeAt(0)}\uE101`)
      i = end < 0 ? command.length : end
    } else if (c === '"' || (c === '$' && command[i + 1] === '"')) {
      if (c === '$') i++
      for (i++; i < command.length && command[i] !== '"'; i++) {
        if (command[i] === '\\' && '$`"\\\n'.includes(command[i + 1] ?? '')) {
          i++
          if (command[i] !== '\n') {
            const char = command[i]
            out += char === ' ' ? '\uE000' : /[\t\r\n;|&()<>]/.test(char) ? `\uE100${char.charCodeAt(0)}\uE101` : char
          }
        } else {
          const char = command[i]
          out += char === ' ' ? '\uE000' : /[\t\r\n;|&()<>]/.test(char) ? `\uE100${char.charCodeAt(0)}\uE101` : char
        }
      }
    } else {
      out += c
    }
  }
  return out
}

function ansiEscape(text, at) {
  const c = text[at]
  const hex = /^x([0-9a-fA-F]{1,2})/.exec(text.slice(at))
  if (hex) return [String.fromCharCode(parseInt(hex[1], 16)), hex[0].length]
  const uni = text[at] === 'u'
    ? /^u([0-9a-fA-F]{1,4})/.exec(text.slice(at))
    : /^U([0-9a-fA-F]{1,8})/.exec(text.slice(at))
  if (uni) {
    const code = parseInt(uni[1], 16)
    return [code <= 0x10ffff ? String.fromCodePoint(code) : '', uni[0].length]
  }
  const oct = /^[0-7]{1,3}/.exec(text.slice(at))
  if (oct) return [String.fromCharCode(parseInt(oct[0], 8)), oct[0].length]
  const named = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' }
  return [Object.hasOwn(named, c) ? named[c] : c, 1]
}

const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', 'time', 'command', 'builtin', 'exec'])
const ONLY_READS_ITS_WORDS = new Set(['echo', 'printf', 'grep', 'egrep', 'fgrep', 'rg'])
const HOLI_WORD = /^(?:\$\{?HOLI_BIN\}?|=?(?:.*[\\/])?[Hh][Oo][Ll][Ii](?:\.[Ee][Xx][Ee])?)$/
const EXPANDS = /[`$]/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const RUNNERS = new Set(['env', 'nohup', 'nice', 'sudo', 'xargs', 'timeout', 'gtimeout', 'stdbuf', 'setsid'])

const HIDDEN_VERB =
  'Part of this Holi command comes from a variable or a substitution, so Holi ' +
  'cannot tell whether it sends something. Check it before allowing.'

function reasonForWords(group, verb, next, command) {
  if (group === undefined) return null
  if (EXPANDS.test(group)) return HIDDEN_VERB
  if (!['google', 'mail'].includes(group) || verb === undefined) return null
  if (EXPANDS.test(verb)) return HIDDEN_VERB
  if (group === 'mail' && verb !== 'send') return null
  if (!Object.hasOwn(REACHES_A_HUMAN, verb)) return null
  return REACHES_A_HUMAN[verb](command, next ?? '', verb)
}

const couldBeOutgoing = (word) =>
  word !== undefined && (EXPANDS.test(word) || Object.hasOwn(REACHES_A_HUMAN, word))

function heldInVariables(line) {
  const parts = line.split(/[\s\uE000|;&()]+/)
  const held = { group: false, verb: false, google: false }
  for (let i = 0; i < parts.length; i++) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=(?:google|mail)$/.test(parts[i])) held.google = true
    if (!['google', 'mail'].includes(parts[i]) || !/(?:holi|HOLI_BIN|\$[A-Za-z_][A-Za-z0-9_]*)(?:\}|\uE10041\uE101|\$_)?$/i.test(parts[i - 1] ?? '')) continue
    if (!parts.slice(Math.max(0, i - 3), i).some((part) => ASSIGNMENT.test(part))) continue
    held.group = true
    if (couldBeOutgoing(parts[i + 1])) held.verb = true
  }
  return held
}

function reasonBehindExpansion(second, third, held) {
  if (held.verb) return HIDDEN_VERB
  if (held.group && couldBeOutgoing(second)) return HIDDEN_VERB
  if (held.google && (couldBeOutgoing(second) || (EXPANDS.test(second ?? '') && couldBeOutgoing(third)))) return HIDDEN_VERB
  return null
}

function stageWords(stage) {
  const tokens = stage.trim().split(/[ \t]+/).filter(Boolean)
  const out = []
  for (let i = 0; i < tokens.length; i++) {
    const redirect = /^(.*?)\d*[<>]/.exec(tokens[i])
    if (redirect === null) {
      out.push(tokens[i])
      continue
    }
    if (redirect[1] !== '') out.push(redirect[1])
    if (/[<>]$/.test(tokens[i])) i++
  }
  return out
}

let scriptsLeft = 8

function reasonInScript(word, command, held) {
  const unclear = 'Holi cannot check this shell script for outgoing mail or invitations. Check the script before allowing.'
  if (scriptsLeft-- <= 0 || EXPANDS.test(word)) return unclear
  let fd
  try {
    const cwd = realpathSync(payload.cwd ?? process.cwd())
    const path = realpathSync(resolve(cwd, word.replaceAll('\uE000', ' ')))
    const local = relative(cwd, path)
    if (isAbsolute(local) || local.split(sep)[0] === '..' || !statSync(path).isFile()) return unclear
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const file = fstatSync(fd)
    if (!file.isFile() || file.size > 65536) return unclear
    const bytes = Buffer.alloc(file.size + 1)
    if (readSync(fd, bytes) !== file.size) return unclear
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, file.size))
    if (source.includes('\0')) return unclear
    const reason = reasonToAsk(source, command, held)
    return reason === null ? null : 'This shell script may send mail or reach other people. Check its actions and timing before allowing.'
  } catch {
    return unclear
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function reasonInStage(tokens, held, command) {
  let at = 0
  while (
    at < tokens.length &&
    (KEYWORDS.has(tokens[at]) ||
      ASSIGNMENT.test(tokens[at]) ||
      (/^-/.test(tokens[at]) && KEYWORDS.has(tokens[at - 1] ?? '')))
  ) {
    at++
  }
  const first = tokens[at]
  if (first === undefined) return null
  const executable = first.slice(first.lastIndexOf('/') + 1)
  if (/^(?:bash|sh|dash|zsh)$/i.test(executable)) {
    let i = at + 1
    while (i < tokens.length && /^[-+]./.test(tokens[i])) {
      const flag = tokens[i++]
      if (flag === '--') break
      if (/^-[^-]*[cs]/.test(flag)) {
        i = tokens.length
        break
      }
      if (/^[-+][^-]*[oO]$/.test(flag) || flag === '--rcfile' || flag === '--init-file') i++
    }
    if (i < tokens.length && tokens[i] !== '-') {
      const reason = reasonInScript(tokens[i], command, held)
      if (reason !== null) return reason
    }
  }
  if (ONLY_READS_ITS_WORDS.has(executable)) return null
  const runs = (word, i) =>
    HOLI_WORD.test(word) || (EXPANDS.test(word) && (i === at || RUNNERS.has(first)))
  for (let i = at; i < tokens.length; i++) {
    if (['google', 'mail'].includes(tokens[i + 1]) && runs(tokens[i], i)) {
      const reason = reasonForWords(tokens[i + 1], tokens[i + 2], tokens[i + 3], command)
      if (reason !== null) return reason
    }
  }
  if (RUNNERS.has(first)) {
    for (let i = at + 1; i < tokens.length; i++) {
      if (HOLI_WORD.test(tokens[i])) {
        const reason = reasonForWords(tokens[i + 1], tokens[i + 2], tokens[i + 3], command)
        if (reason !== null) return reason
        break
      }
      if (!/^-|^\d/.test(tokens[i]) && !ASSIGNMENT.test(tokens[i]) && !/^-/.test(tokens[i - 1])) break
    }
    const i = tokens.findIndex((word, j) => j > at && EXPANDS.test(word))
    if (i > 0) {
      const reason = reasonBehindExpansion(tokens[i + 1], tokens[i + 2], held)
      if (reason !== null) return reason
    }
  }
  if (HOLI_WORD.test(first)) return reasonForWords(tokens[at + 1], tokens[at + 2], tokens[at + 3], command)
  if (EXPANDS.test(first)) return reasonBehindExpansion(tokens[at + 1], tokens[at + 2], held)
  return null
}

function withSubstitutionsAsWords(words) {
  let out = words
  for (let before; before !== out; ) {
    before = out
    out = out.replace(/\$\([^()]*\)/g, '$$_').replace(/`[^`]*`/g, '$$_')
  }
  return out
}

function reasonInWords(words, command, held) {
  const line = withSubstitutionsAsWords(words)
    .replace(/&>/g, '>')
    .replace(/\d*[<>]&[\d-]+/g, ' ')
  for (const stage of line.split(/[|;&()\n]/)) {
    const reason = reasonInStage(stageWords(stage), held, command)
    if (reason !== null) return reason
  }
  return null
}

const FEEDS_SHELL = /(?:^|[\s|;&(])(?:eval|source|(?:\S*\/)?(?:ba|z|da)?sh)(?:\s|<|$)|(?:^|[|;&(])\s*\.\s/

const SURE_HEREDOC = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n$`\\]*"|\\[\w.-]|[\w.,:=@%+\/-])+)(?=[\s;|&()<>]|$)/

function codeOf(command) {
  let code = ''
  const textBodies = []
  let pending = []
  let quote = null
  let depth = 0
  const frames = []
  for (let i = 0; i < command.length; ) {
    const c = command[i]
    if (quote === "'") {
      code += c
      if (c === "'") quote = null
      i++
    } else if (c === '\\') {
      code += command.slice(i, i + 2)
      i += 2
    } else if (quote === '"' && !(command.startsWith('$(', i) && command[i + 2] !== '(')) {
      code += c
      if (c === '"') quote = null
      i++
    } else if (command.startsWith('$(', i) && command[i + 2] !== '(') {
      frames.push({ quote, depth })
      quote = null
      depth = 0
      code += '$('
      i += 2
    } else if (c === "'" || c === '"') {
      quote = c
      code += c
      i++
    } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) {
      const end = command.indexOf('\n', i)
      i = end < 0 ? command.length : end
    } else if (command.startsWith('${', i) || command.startsWith('((', i)) {
      const close = c === '$' ? '}' : '))'
      const end = command.indexOf(close, i)
      const stop = end < 0 ? i + 1 : end + close.length
      code += command.slice(i, stop)
      i = stop
    } else if (c === '\n' && pending.length > 0) {
      const joined = code.replace(/\\\n/g, ' ')
      const line = joined.slice(joined.lastIndexOf('\n') + 1)
      const feedsShell = FEEDS_SHELL.test(line)
      code += '\n'
      i++
      for (const { dash, tag, expands } of pending) {
        const start = i
        for (;;) {
          const end = command.indexOf('\n', i)
          const text = command.slice(i, end < 0 ? command.length : end)
          const bodyEnd = i
          i = end < 0 ? command.length : end + 1
          const closed = (dash ? text.replace(/^\t+/, '') : text) === tag
          if (closed || end < 0) {
            const body = command.slice(start, closed ? bodyEnd : i)
            if (feedsShell || !closed) code += `${body}\n`
            else if (expands) textBodies.push(body)
            break
          }
        }
      }
      pending = []
    } else if (c === '(') {
      depth++
      code += c
      i++
    } else if (c === ')') {
      if (depth === 0 && frames.length > 0) ({ quote, depth } = frames.pop())
      else depth = Math.max(0, depth - 1)
      code += c
      i++
    } else {
      const opens = c === '<' && command[i + 1] === '<' && command[i + 2] !== '<' && command[i - 1] !== '<'
      const heredoc = opens ? SURE_HEREDOC.exec(command.slice(i)) : null
      const line = opens ? code.slice(code.lastIndexOf('\n') + 1) : ''
      if (opens && (heredoc === null || depth > 1 || !/(?:^|[\s;|&()])$/.test(line) || /\[|\(\(/.test(line))) {
        const rest = command.slice(i + 2)
        code += ` ${rest.replace(/\\\n/g, '').replace(/['"\\#]/g, '')}\n${rest}`
        break
      }
      if (heredoc !== null) {
        pending.push({
          dash: heredoc[1] === '-',
          tag: heredoc[2].replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, single, double, escaped) => single ?? double ?? escaped),
          expands: !/['"\\]/.test(heredoc[2]),
        })
        code += ' '
        i += heredoc[0].length
      } else {
        code += c
        i++
      }
    }
  }
  return { code, textBodies }
}

function closingParen(source, from) {
  let depth = 1
  for (let j = from; j < source.length; j++) {
    const c = source[j]
    if (c === '\\') {
      j++
    } else if (c === "'") {
      const end = source.indexOf("'", j + 1)
      if (end < 0) return source.length
      j = end
    } else if (c === '"') {
      for (j++; j < source.length && source[j] !== '"'; j++) if (source[j] === '\\') j++
    } else if (c === '(') {
      depth++
    } else if (c === ')' && --depth === 0) {
      return j
    }
  }
  return source.length
}

function substitutionBodies(source, plain) {
  const bodies = []
  let inDouble = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') {
      i++
    } else if (!plain && c === "'" && !inDouble) {
      const end = source.indexOf("'", i + 1)
      if (end < 0) break
      i = end
    } else if (!plain && c === '"') {
      inDouble = !inDouble
    } else if (c === '$' && source[i + 1] === '(') {
      const end = closingParen(source, i + 2)
      bodies.push(source.slice(i + 2, end))
      i = end
    } else if (c === '`') {
      let end = i + 1
      while (end < source.length && source[end] !== '`') end += source[end] === '\\' ? 2 : 1
      bodies.push(source.slice(i + 1, end).replace(/\\([`\\$])/g, '$1'))
      i = end
    }
  }
  return bodies
}

const WRAPPER = /(^|[\s|;&(])(?:eval|(?:\S*\/)?(?:ba|z|da)?sh(?:\s+[-+]\S+(?:\s+pipefail)?)*?\s+-\w*c)\b/g

function reasonToAsk(command, shown = command, outer = null) {
  const { code, textBodies } = codeOf(command)
  const words = asTheShellReads(code)
  const own = heldInVariables(withSubstitutionsAsWords(words))
  const held = outer === null ? own : {
    group: own.group || outer.group,
    verb: own.verb || outer.verb,
    google: own.google || outer.google,
  }
  const direct = reasonInWords(words, shown, held)
  if (direct !== null) return direct
  const inner = [
    ...substitutionBodies(code, false),
    ...textBodies.flatMap((body) => substitutionBodies(body, true)),
  ]
  for (const body of inner) {
    const reason = reasonToAsk(body, shown, held)
    if (reason !== null) return reason
  }
  if (words.search(WRAPPER) < 0) return null
  const unwrapped = words
    .replace(/\uE100(\d+)\uE101/g, (_, code) => String.fromCharCode(Number(code)))
    .replaceAll('\uE000', ' ')
    .replace(WRAPPER, '$1\n')
  return reasonToAsk(unwrapped, shown, held)
}

const raw = await readStdin()

let payload
try {
  payload = JSON.parse(raw)
} catch {
  await ask('Holi could not read this tool call, so it is asking rather than assuming it is safe.')
}

if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
  await ask('Holi could not read this tool call, so it is asking rather than assuming it is safe.')
}

const SENDS = /(?:^|_)(send|reply|forward)(?:_|$)/i
const MAILISH = /gmail|mail|email/i

if (typeof payload.tool_name === 'string' && payload.tool_name.startsWith('mcp__')) {
  const tool = payload.tool_name.slice(payload.tool_name.lastIndexOf('__') + 2)
  if (SENDS.test(tool) && MAILISH.test(payload.tool_name)) {
    await ask(
      'This sends mail through a claude.ai Gmail connector rather than through Holi. ' +
        'Holi cannot see the recipients or the message, and none of its own protections ' +
        'apply — the mail is sent with a separate connection to Google. ' +
        'It cannot be recalled, so Holi asks every time.',
    )
  }
  pass()
}

if (payload.tool_name !== 'Bash') pass()

const command = payload.tool_input?.command
if (typeof command !== 'string') {
  await ask('Holi could not read this command, so it is asking rather than assuming it is safe.')
}

let reason
try {
  reason = reasonToAsk(command)
} catch {
  await ask('Holi could not read this command, so it is asking rather than assuming it is safe.')
}
if (reason !== null) await ask(reason)

pass()
