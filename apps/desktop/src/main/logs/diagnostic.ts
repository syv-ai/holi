/** Safe bounded text shared by captured logs and native recovery diagnostics. */
import { format, types } from 'node:util'
import { scrubSecrets } from '../activity/log'

const MAX_TEXT = 8000
const MAX_DIAGNOSTIC_RECORDS = 12
const MAX_ERROR_DEPTH = 8
const MAX_ERROR_FIELD = 180

type DiagnosticRecord = { value: unknown; depth: number; path: string }
const MAX_ARGS = 32
const MAX_PRIMITIVE = 160
const MAX_FORMAT_STRING = MAX_TEXT * 2
const MAX_OBJECT_FIELDS = 8

function isError(value: unknown): value is Error {
  return types.isNativeError(value)
}

function ownDescriptor(value: object, key: PropertyKey): PropertyDescriptor | undefined {
  try {
    return Object.getOwnPropertyDescriptor(value, key)
  } catch {
    return undefined
  }
}

function ownData(value: object, key: PropertyKey): unknown {
  const descriptor = ownDescriptor(value, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function scrubCap(text: string, limit: number): string {
  const scrubbed = scrubSecrets(text)
  const marker = '…[truncated]'
  return scrubbed.length > limit
    ? `${scrubbed.slice(0, Math.max(0, limit - marker.length))}${marker}`
    : scrubbed
}

function scalar(value: unknown): string | undefined {
  if (value === null) return 'null'
  if (['string', 'number', 'boolean', 'bigint', 'undefined'].includes(typeof value)) {
    return String(value)
  }
  return undefined
}

function errorName(error: Error): string {
  const ownName = ownData(error, 'name')
  if (typeof ownName === 'string' && ownName) return ownName
  // Native Error names are inherited data properties on their prototypes.
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(error)
  } catch {
    return 'Error'
  }
  for (let depth = 0; prototype && depth < 8; depth++) {
    const name = ownData(prototype, 'name')
    if (typeof name === 'string' && name) return name
    try {
      prototype = Object.getPrototypeOf(prototype)
    } catch {
      break
    }
  }
  return 'Error'
}

function errorSummary(error: Error): string {
  const message = ownData(error, 'message')
  const code = ownData(error, 'code')
  const label = scrubCap(errorName(error), MAX_ERROR_FIELD)
  const text = typeof message === 'string' ? scrubCap(message, MAX_ERROR_FIELD) : ''
  const codeText = scalar(code)
  const codePart =
    codeText === undefined || codeText === 'undefined'
      ? ''
      : ` [code: ${scrubCap(codeText, MAX_ERROR_FIELD)}]`
  return `${label}${text ? `: ${text}` : ''}${codePart}`
}

function safeValue(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (isError(value)) return errorSummary(value)
  const primitive = scalar(value)
  if (primitive !== undefined) return scrubCap(primitive, MAX_PRIMITIVE)
  if (typeof value !== 'object' || value === null) return '[Object]'
  if (seen.has(value)) return '[cycle]'
  if (depth >= 2) return Array.isArray(value) ? '[Array]' : '[Object]'
  seen.add(value)
  if (Array.isArray(value)) {
    const items: string[] = []
    const lengthDescriptor = ownDescriptor(value, 'length')
    const length = lengthDescriptor && 'value' in lengthDescriptor ? lengthDescriptor.value : 0
    const count = typeof length === 'number' ? Math.min(length, MAX_OBJECT_FIELDS) : 0
    for (let index = 0; index < count; index++) {
      const item = ownData(value, String(index))
      items.push(item === undefined ? '[empty]' : safeValue(item, depth + 1, seen))
    }
    return `[${items.join(', ')}${count < (typeof length === 'number' ? length : 0) ? ', …[truncated]' : ''}]`
  }
  let prototype: object | null
  try {
    prototype = Object.getPrototypeOf(value)
  } catch {
    return '[Object]'
  }
  if (prototype !== Object.prototype && prototype !== null) return '[Object]'
  const fields: string[] = []
  let count = 0
  let truncated = false
  let keys: PropertyKey[]
  try {
    keys = Reflect.ownKeys(value)
  } catch {
    return '[Object]'
  }
  truncated = keys.length > MAX_OBJECT_FIELDS
  for (const key of keys.slice(0, MAX_OBJECT_FIELDS)) {
    const descriptor = ownDescriptor(value, key)
    if (!descriptor?.enumerable) continue
    if (!('value' in descriptor)) continue
    if (count++ >= MAX_OBJECT_FIELDS) {
      truncated = true
      break
    }
    const name = typeof key === 'string' ? key : key.toString()
    const text = safeValue(descriptor.value, depth + 1, seen)
    const field = typeof descriptor.value === 'string' ? JSON.stringify(text) : text
    fields.push(`${JSON.stringify(scrubCap(name, MAX_PRIMITIVE))}: ${field}`)
  }
  return scrubSecrets(`{${fields.join(', ')}${truncated ? ', …' : ''}}`)
}

function boundedFormat(args: unknown[], limit = MAX_TEXT): string {
  const selected = args.slice(0, MAX_ARGS)
  if (selected.length === 0) return ''
  // Only complete bounded strings reach Node's formatter: even %j cannot
  // traverse objects or invoke their hooks. Never clip a substitution before
  // context-aware scrubbing: a missing quote can expose a credential's tail.
  // Oversized strings are omitted wholesale instead of partially serialized.
  if (typeof selected[0] === 'string' && selected[0].length > MAX_FORMAT_STRING) {
    const scope = /^\[[\w:./@-]{1,48}\]/.exec(selected[0])?.[0] ?? ''
    return scrubCap(`${scope} [format truncated]`, limit)
  }
  let omitted = args.length > selected.length
  const values = selected.map((value) => {
    const text = typeof value === 'string' ? value : safeValue(value)
    if (text.length <= MAX_FORMAT_STRING) return text
    omitted = true
    return '[oversized argument omitted]'
  })
  const suffix = omitted ? ' …[arguments truncated]' : ''
  return scrubCap(format(...values) + suffix, limit)
}

/**
 * Format bounded data rather than handing original objects to Node's formatter.
 * Descriptors avoid custom inspection, JSON hooks and ordinary field accessors.
 * Native stack formatting is guarded but may invoke Error.prepareStackTrace or
 * error metadata accessors; proxy reflection is not sandboxed. Error
 * traversal is breadth-first (12 total records, 8 levels), with 180-character
 * error fields, 160-character primitive causes and 32 arguments. Format inputs
 * over 16000 characters are omitted whole; the final line is at most 8000.
 * Summaries precede stacks, and shortened output is marked.
 */
export function formatAppLogDiagnostic(...args: unknown[]): string {
  const roots = args.slice(0, MAX_ARGS).filter(isError)
  const context = boundedFormat(args, roots.length ? 1200 : MAX_TEXT)
  if (roots.length === 0) return context

  const queue: DiagnosticRecord[] = roots.map((error, index) => ({
    value: error,
    depth: 0,
    path: `error ${index + 1}`,
  }))
  const seen = new Set<Error>()
  const summaries: string[] = []
  const stacks: string[] = []
  let truncated = args.length > MAX_ARGS
  let records = 0
  const nativeStackGetter = ownDescriptor(new Error(), 'stack')?.get

  while (queue.length > 0 && records < MAX_DIAGNOSTIC_RECORDS) {
    const current = queue.shift()!
    records++
    if (!isError(current.value)) {
      if (typeof current.value === 'string' && current.value.length > MAX_PRIMITIVE)
        truncated = true
      summaries.push(`${current.path}: ${scrubCap(safeValue(current.value), MAX_ERROR_FIELD)}`)
      continue
    }
    const error = current.value
    if (seen.has(error)) {
      summaries.push(`${current.path}: [cycle]`)
      continue
    }
    seen.add(error)
    summaries.push(`${current.path}: ${errorSummary(error)}`)
    const stackDescriptor = ownDescriptor(error, 'stack')
    let stack = stackDescriptor && 'value' in stackDescriptor ? stackDescriptor.value : undefined
    if (stack === undefined && nativeStackGetter && stackDescriptor?.get === nativeStackGetter) {
      try {
        stack = nativeStackGetter.call(error)
      } catch {
        stack = undefined
      }
    }
    if (typeof stack === 'string') stacks.push(scrubCap(stack, MAX_ERROR_FIELD * 4))
    const causeDescriptor = ownDescriptor(error, 'cause')
    const errors = ownData(error, 'errors')
    if (current.depth >= MAX_ERROR_DEPTH) {
      if ((causeDescriptor && 'value' in causeDescriptor) || errors !== undefined) truncated = true
      continue
    }
    if (causeDescriptor && 'value' in causeDescriptor) {
      queue.push({
        value: causeDescriptor.value,
        depth: current.depth + 1,
        path: `${current.path} cause`,
      })
    }
    if (Array.isArray(errors)) {
      const lengthDescriptor = ownDescriptor(errors, 'length')
      const length =
        lengthDescriptor &&
        'value' in lengthDescriptor &&
        typeof lengthDescriptor.value === 'number'
          ? lengthDescriptor.value
          : 0
      for (let index = 0; index < Math.min(length, MAX_DIAGNOSTIC_RECORDS); index++) {
        const value = ownData(errors, String(index))
        if (value !== undefined)
          queue.push({
            value,
            depth: current.depth + 1,
            path: `${current.path} error ${index + 1}`,
          })
      }
      if (length > MAX_DIAGNOSTIC_RECORDS) truncated = true
    }
  }
  if (queue.length > 0) truncated = true
  if (truncated) summaries.push('[error diagnostics truncated]')
  const pieces = [context, summaries.join('\n'), ...stacks].filter(Boolean)
  return scrubCap(pieces.join('\n'), MAX_TEXT)
}
