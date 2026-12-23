import { vaultSandbox } from './codex-rules'
import { AGENT_INSTRUCTION_NAMES, isLocalOnlyPath } from './path-safety'
import { readAllowList, writeRuleOf, type AllowList, type WriteRule } from './run-rules'

const TYPE_SHAPE = /^(?:\*\*\/)?\*\.[^/]*$/
const FILE_TYPE = /^(?:\*\*\/)?\*\.([A-Za-z0-9]+)$/
const EXAMPLE = '`Edit(**/*.meeting)`'

const words = (list: string): string[] => list.trim().split(/\s+/)

const CLOSED_TYPES: ReadonlySet<string> = new Set([
  ...words('md mdx mdc markdown'),
  ...words('json jsonc json5 yaml yml toml ini cfg conf config properties plist lock rules reg'),
  ...words('js mjs cjs jsx ts mts cts tsx node wasm html htm xhtml app'),
  ...words('sh bash zsh fish command ps1 psm1 bat cmd vbs hta py pyw rb pl php lua jar'),
  ...words('exe com scr msi dll so dylib pkg dmg deb rpm desktop lnk workflow scpt applescript'),
  ...words('env secrets local git github gitignore gitattributes gitmodules gitkeep envrc npmrc'),
  ...words('claude codex agents pi holi cursor vscode idea husky'),
])

const everyFolder = (spec: string): boolean => spec.replace(/^\.?\//, '').startsWith('*')

export function fileTypeOf(rule: string): string | null {
  const write = writeRuleOf(rule)
  if (write?.tool !== 'Edit' || write.rule !== `Edit(${write.spec})`) return null
  return FILE_TYPE.exec(write.spec)?.[1] ?? null
}

function pluginWriteError({ rule, tool, spec }: WriteRule): string | null | undefined {
  if (!TYPE_SHAPE.test(spec)) {
    return everyFolder(spec) && isLocalOnlyPath(spec)
      ? `\`${rule}\` names a file that stays on one machine. A rule that reaches every folder cannot name one.`
      : undefined
  }
  if (tool !== 'Edit') {
    return `\`${rule}\` allows nothing: agents read the path of a write rule on \`Edit\` only. Write \`Edit(${spec})\`.`
  }
  const type = fileTypeOf(rule)
  if (type === null) {
    return `\`${rule}\` does not name one file type. After \`*.\` come letters and digits only, as ${EXAMPLE}.`
  }
  return CLOSED_TYPES.has(type.toLowerCase())
    ? `\`${rule}\` reaches files in every folder that hold notes, instructions, settings or programs. Name the folder the plugin writes: \`Edit(digests/**)\`.`
    : null
}

function providerError(allow: readonly string[], provider: string): string | null {
  if (provider === 'codex') {
    const sandbox = vaultSandbox(allow)
    return sandbox.ok ? null : `${sandbox.message} Claude Code can start a run with this rule.`
  }
  if (provider === 'pi') {
    const typed = allow.find((rule) => fileTypeOf(rule) !== null)
    return typed === undefined
      ? null
      : `\`${typed}\` keeps a run to one file type, which Pi cannot do, so no run starts with it. Claude Code can start a run with this rule.`
  }
  return null
}

export function readPluginAllowList(raw: unknown, provider: string): AllowList {
  const read = readAllowList(raw, pluginWriteError)
  if (!read.ok) return read
  const error = providerError(read.allow, provider)
  return error === null ? read : { ok: false, error }
}

const EVERY_FOLDER_DENY: readonly string[] = [
  'Edit(**/.*)',
  'Edit(**/*.local.*)',
  ...AGENT_INSTRUCTION_NAMES.map(
    (name) => `Edit(**/${name.replace(/^[^.]+/, (stem) => stem.toUpperCase())})`,
  ),
]

export function pluginRunDeny(allow: readonly string[]): string[] {
  return allow.some((rule) => everyFolder(writeRuleOf(rule)?.spec ?? ''))
    ? [...EVERY_FOLDER_DENY]
    : []
}
