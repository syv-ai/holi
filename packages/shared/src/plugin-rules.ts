import { vaultSandbox } from './codex-rules'
import { AGENT_INSTRUCTION_NAMES, isLocalOnlyPath } from './path-safety'
import {
  RULE_WILDCARD,
  readAllowList,
  writeRuleOf,
  type AllowList,
  type WriteRule,
} from './run-rules'

const FILE_TYPE = /^\*\.([A-Za-z0-9]+)$/
const EXAMPLE = '`Edit(**/*.meeting)`'

const words = (list: string): string[] => list.trim().split(/\s+/)

const CLOSED_TYPES: ReadonlySet<string> = new Set([
  ...words('md mdx mdc markdown mdown mkd mkdn rmd qmd rst adoc org txt'),
  ...words('skill prompt agent chatmode instructions mcpb dxt'),
  ...words('json jsonc json5 yaml yml toml ini cfg conf config properties plist lock rules reg'),
  ...words('service timer mobileconfig pem key crt'),
  ...words('js mjs cjs jsx ts mts cts tsx node wasm html htm xhtml app vue svelte astro'),
  ...words('css svg xml xsl xslt shtml mht mhtml hbs ejs njk'),
  ...words('sh bash zsh fish ksh csh tcsh nu command ps1 psm1 psd1 ps1xml bat cmd vbs vbe'),
  ...words('jse ws wsf wsh sct hta py pyw ipynb rb pl php lua tcl awk jar jnlp'),
  ...words('swift go rs c cpp java cs vb r jl sql ex exs groovy kts nix'),
  ...words('exe com scr msi msix appx cpl msc pif xll inf dll so dylib bin out run appimage'),
  ...words('pkg dmg deb rpm desktop workflow scpt applescript terminal tool action'),
  ...words('lnk url webloc inetloc fileloc docm dotm xlsm xltm pptm'),
  ...words('mk cmake make ninja bzl gradle tf tfvars rake gemspec podspec'),
  ...words('csproj vcxproj fsproj proj props targets sln pth'),
  ...words('env secrets local git github gitignore gitattributes gitmodules gitkeep envrc npmrc'),
  ...words('claude codex agents pi holi cursor vscode idea husky'),
])

export interface EveryFolderWrite {
  target: string
  type: string | null
}

export function everyFolderWrite(rule: string): EveryFolderWrite | null {
  const path = (writeRuleOf(rule)?.spec ?? '').replace(/^\.?\//, '')
  if (!path.startsWith('*')) return null
  const target = path.replace(/^\*\*\//, '')
  return { target, type: FILE_TYPE.exec(target)?.[1] ?? null }
}

function pluginWriteError({ rule, tool, spec }: WriteRule): string | null | undefined {
  const wide = everyFolderWrite(rule)
  if (wide === null) return undefined
  const { target, type } = wide
  if (tool !== 'Edit') {
    return `\`${rule}\` allows nothing: agents read the path of a write rule on \`Edit\` only. Write \`Edit(${spec})\`.`
  }
  if (isLocalOnlyPath(target)) {
    return `\`${rule}\` names a file that stays on one machine. A rule that reaches every folder cannot name one.`
  }
  if (!RULE_WILDCARD.test(target)) return undefined
  if (type === null || (rule !== `Edit(**/${target})` && rule !== `Edit(${target})`)) {
    return `\`${rule}\` reaches every folder. Such a rule names one file type in letters and digits, as ${EXAMPLE}, or one whole file name without a wildcard, as \`Edit(**/journal.md)\`.`
  }
  return CLOSED_TYPES.has(type.toLowerCase())
    ? `\`${rule}\` reaches files in every folder that hold notes, instructions, settings, keys or programs. Name the folder the plugin writes: \`Edit(digests/**)\`.`
    : null
}

function unkeptRule(allow: readonly string[], provider: string): string | undefined {
  if (provider !== 'codex' && provider !== 'pi') return undefined
  const wide = allow.find((rule) => everyFolderWrite(rule) !== null)
  if (wide !== undefined || provider === 'pi') return wide
  const shell = allow.find((rule) => {
    const tool = rule.trim().match(/^[A-Za-z_][\w.-]*/)?.[0]
    return (
      provider === 'codex' && tool !== undefined && ['Bash', 'PowerShell', 'Monitor'].includes(tool)
    )
  })
  if (shell !== undefined) return shell
  const sandbox = vaultSandbox(allow)
  return sandbox.ok ? undefined : sandbox.rule
}

export function readPluginAllowList(raw: unknown, provider: string): AllowList {
  const read = readAllowList(raw, pluginWriteError)
  if (!read.ok) return read
  const rule = unkeptRule(read.allow, provider)
  if (rule === undefined) return read
  const agent = provider === 'codex' ? 'Codex' : 'Pi'
  return {
    ok: false,
    error: `${agent} cannot keep a run to \`${rule}\`, so no run starts with it. Claude Code can start a run with this rule.`,
  }
}

const CLOSED_NAMES: readonly string[] = [
  '.*',
  '*.local.*',
  ...AGENT_INSTRUCTION_NAMES.map((name) => name.replace(/^[^.]+/, (stem) => stem.toUpperCase())),
]

const EVERY_FOLDER_DENY: readonly string[] = CLOSED_NAMES.flatMap((name) => [
  `Edit(**/${name})`,
  `Edit(/**/${name})`,
])

export function pluginRunDeny(allow: readonly string[]): string[] {
  return allow.some((rule) => everyFolderWrite(rule) !== null) ? [...EVERY_FOLDER_DENY] : []
}
