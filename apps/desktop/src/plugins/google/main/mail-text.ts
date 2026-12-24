import { decodeHTML } from 'entities'

const INVISIBLE =
  /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g

const QUOTE_START =
  /^\s*(?:On .{1,240} (?:wrote|schrieb|a écrit|escribió|ha scritto)\s*:|(?:Le|Am|El) .{1,240} (?:wrote|schrieb|a écrit|escribió)\s*:|Den .{1,240} skrev .{1,120}:|Am .{1,240} schrieb .{1,120}:)\s*$/i
const FORWARD_START =
  /^\s*(?:-{2,}\s*(?:Forwarded message|Original Message)(?:\s*-+)?|Begin forwarded message:|転送メッセージ)\s*$/i
const FORWARD_HEADER = /^\s*(from|sent|date|to|subject)\s*:\s*\S/i
const MOBILE_SIGNATURE =
  /^\s*(?:Sent from my (?:iPhone|iPad|Android|mobile device)\.?|Get Outlook for (?:iOS|Android))\s*$/i
const SIGNATURE_DELIMITER = /^-- [ \t]*$/
const POSTSCRIPT = /^\s*(?:P\.?S\.?|P\.?P\.?S\.?|NB)\s*[:.! -]/i
const CALENDAR_LABEL =
  /^\s*(?:Join with Google Meet|Join Google Meet|Join Zoom Meeting|Join Microsoft Teams Meeting|Join meeting|Meeting link|Video call link|Google Meet joining info)(?:\s*:)?\s*$/i
const PROVIDER_LINK =
  /^\s*https?:\/\/(?:meet\.google\.com|zoom\.us|[\w.-]+\.zoom\.us|teams\.microsoft\.com)\/[^\s<>]+\s*$/i
const PIN = String.raw`PIN:(?:[^\S ]* |\s*[\d#](?:[\d #]*[\d#])?)`
const PHONE = String.raw`(?:\+ *)?[\d()-](?:[\d ()-]*[\d()-])?`
const CALENDAR_DETAIL = new RegExp(
  String.raw`^\s*(?:Dial in:(?:[^\S ]* |\s*${PHONE}(?:\s+${PIN})?)|${PIN})\s*$`,
  'i',
)

function forwardHistoryEnd(lines: string[], marker: number): number | null {
  const headerEnd = Math.min(marker + 8, lines.length)
  let lastHeader = -1
  const fields = new Set<string>()
  for (let index = marker + 1; index < headerEnd; index++) {
    const field = lines[index]!.match(FORWARD_HEADER)?.[1]?.toLowerCase()
    if (field) {
      fields.add(field)
      lastHeader = index
    }
  }
  if (!fields.has('from') || !fields.has('subject') || (!fields.has('sent') && !fields.has('date')))
    return null

  let index = lastHeader + 1
  while (index < lines.length && lines[index]!.trim() === '') index++
  if (index === lines.length || !/^\s*>/.test(lines[index]!)) return null
  let lastQuote = index
  for (; index < lines.length; index++) {
    if (lines[index]!.trim() === '') continue
    if (!/^\s*>/.test(lines[index]!)) break
    lastQuote = index
  }
  return lastQuote
}

function quoteFollows(lines: string[], start: number): boolean {
  let next = start + 1
  while (next < lines.length && lines[next]!.trim() === '') next++
  return next < lines.length && /^\s*>/.test(lines[next]!)
}

function isCalendarHeader(lines: string[], index: number): boolean {
  if (!CALENDAR_LABEL.test(lines[index]!)) return false
  const next = lines.slice(index + 1, index + 4).find((line) => line.trim() !== '')
  return next !== undefined && PROVIDER_LINK.test(next)
}

export function cleanMailText(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  let quotedBlock = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (QUOTE_START.test(line) && quoteFollows(lines, index)) {
      quotedBlock = true
      continue
    }
    if (quotedBlock && /^\s*>/.test(line)) continue
    if (line.trim() !== '') quotedBlock = false
    if (FORWARD_START.test(line)) {
      const historyEnd = forwardHistoryEnd(lines, index)
      if (historyEnd !== null) {
        index = historyEnd
        continue
      }
      kept.push(line)
      continue
    }
    if (MOBILE_SIGNATURE.test(line)) continue
    if (SIGNATURE_DELIMITER.test(line)) {
      let end = index + 1
      while (
        end < lines.length &&
        lines[end]!.trim() !== '' &&
        !POSTSCRIPT.test(lines[end]!) &&
        !QUOTE_START.test(lines[end]!) &&
        !FORWARD_START.test(lines[end]!)
      )
        end++
      index = end - 1
      continue
    }
    if (isCalendarHeader(lines, index)) {
      let end = index + 1
      while (
        end < lines.length &&
        end <= index + 6 &&
        (lines[end]!.trim() === '' ||
          CALENDAR_LABEL.test(lines[end]!) ||
          PROVIDER_LINK.test(lines[end]!) ||
          CALENDAR_DETAIL.test(lines[end]!))
      )
        end++
      index = end - 1
      continue
    }
    kept.push(line)
  }
  return kept
    .join('\n')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function cleanSearchSnippet(text: string): string {
  const protectedText = text.replace(/&(?=[a-z]\w*-[\w-]*;)/gi, '&amp;')
  return decodeHTML(protectedText)
    .replace(INVISIBLE, '')
    .replace(/\u00a0/g, ' ')
    .trim()
}
