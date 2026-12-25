import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { shellTitle } from './default-shell'

export interface ShellLaunch {
  args: string[]
  env: Record<string, string>
}

const USER_ZDOTDIR = 'HOLI_USER_ZDOTDIR'

export const LAST_ON_PATH = 'HOLI_LAST_ON_PATH'

function zshSource(file: string): string {
  return [
    `__holi_zdotdir="$ZDOTDIR"`,
    `ZDOTDIR="\${${USER_ZDOTDIR}:-$HOME}"`,
    `[[ -r "$ZDOTDIR/${file}" ]] && builtin source "$ZDOTDIR/${file}"`,
    `${USER_ZDOTDIR}="$ZDOTDIR"`,
    `ZDOTDIR="$__holi_zdotdir"`,
  ].join('\n')
}

const ZSH_FINISH = [
  `if [[ -n "$${LAST_ON_PATH}" ]]; then path=("\${(@)path:#$${LAST_ON_PATH}}" "$${LAST_ON_PATH}"); fi`,
  `ZDOTDIR="$${USER_ZDOTDIR}"`,
  `[[ "$ZDOTDIR" == "$HOME" ]] && unset ZDOTDIR`,
  `unset ${USER_ZDOTDIR} ${LAST_ON_PATH} __holi_zdotdir`,
].join('\n')

const ZSH_HOOK = `
__holi_osc7() {
  emulate -L zsh
  setopt extendedglob
  local LC_ALL=C
  local enc=\${PWD//(#m)[^A-Za-z0-9\\/._~-]/%\${(l:2::0:)$(( [##16] #MATCH ))}}
  builtin printf '\\e]7;file://%s%s\\a' "$HOST" "$enc"
}
autoload -Uz add-zsh-hook && add-zsh-hook precmd __holi_osc7`

const HEADER = '# Holi shell integration (docs/features/status-bar.md). Rewritten each run.'

const ZSH_FILES: Record<string, string> = {
  '.zshenv': `${HEADER}\n${zshSource('.zshenv')}\n`,
  '.zprofile': `${HEADER}\n${zshSource('.zprofile')}\n`,
  '.zshrc': [
    HEADER,
    `if [[ "$HISTFILE" == "$ZDOTDIR/.zsh_history" ]]; then HISTFILE="\${${USER_ZDOTDIR}:-$HOME}/.zsh_history"; fi`,
    zshSource('.zshrc'),
    ZSH_HOOK,
    `[[ -o login ]] || { ${ZSH_FINISH.split('\n').join('; ')}; }`,
    '',
  ].join('\n'),
  '.zlogin': `${HEADER}\n${zshSource('.zlogin')}\n${ZSH_FINISH}\n`,
}

const PWSH_INIT = `${HEADER}
if (-not (Test-Path variable:global:__holi_prompt)) {
  $global:__holi_prompt = $function:prompt
  function global:prompt {
    $status = $?
    # Safe under Set-StrictMode, where reading a variable never set throws.
    $had = Test-Path variable:global:LASTEXITCODE
    $code = if ($had) { $global:LASTEXITCODE }
    $osc = ''
    try {
      if ($PWD.Provider.Name -eq 'FileSystem') {
        $url = [System.Uri]::new($PWD.ProviderPath).AbsoluteUri
        $osc = [string][char]27 + ']7;' + $url + [string][char]7
      }
    } catch {}
    if ($had) { $global:LASTEXITCODE = $code }
    # Their prompt reads $? first, so hand it the status the command left.
    if (-not $status) { $null = Get-Item -LiteralPath '::holi' -ErrorAction Ignore }
    $text = & $global:__holi_prompt
    if ($had) { $global:LASTEXITCODE = $code }
    $osc + $text
  }
}
`

const bashInit = (pathSetup: string): string => `${HEADER}
# What a login bash reads, since --init-file makes it a non-login one.
if [ -r /etc/profile ]; then . /etc/profile; fi
for __holi_f in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [ -r "$__holi_f" ]; then . "$__holi_f"; break; fi
done
unset __holi_f
if [ -n "$${LAST_ON_PATH}" ]; then
  PATH=":$PATH:"
  PATH=\${PATH//":$${LAST_ON_PATH}:"/:}
  PATH="\${PATH#:}"
  PATH="\${PATH%:}:$${LAST_ON_PATH}"
  unset ${LAST_ON_PATH}
fi
__holi_osc7() {
  local s=$? LC_ALL=C p="$PWD" out="" c i n
${pathSetup}  for ((i = 0; i < \${#p}; i++)); do
    c="\${p:i:1}"
    case "$c" in
      [A-Za-z0-9/._~-]) out+="$c" ;;
      *) printf -v n '%d' "'$c"; printf -v c '%%%02X' $((n & 255)); out+="$c" ;;
    esac
  done
  builtin printf '\\e]7;file://%s%s\\a' "$HOSTNAME" "$out"
  return $s
}
# Last, so the person's own PROMPT_COMMAND still sees the command's status.
__holi_pc="$PROMPT_COMMAND"
while [[ "$__holi_pc" == *[[:space:]\\;] ]]; do __holi_pc="\${__holi_pc%?}"; done
PROMPT_COMMAND="\${__holi_pc:+\$__holi_pc; }__holi_osc7"
unset __holi_pc
`

const BASH_INIT = bashInit('')

const BASH_INIT_WINDOWS = bashInit(
  [
    '  case "$p" in',
    '    /[A-Za-z] | /[A-Za-z]/*) ;;',
    '    *) p="$(cygpath -m "$PWD" 2>/dev/null)" || p="$PWD"; [[ "$p" == /* ]] || p="/$p" ;;',
    '  esac',
    '',
  ].join('\n'),
)

/** @public */
export function writeShellIntegration(
  dir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const zsh = join(dir, 'zsh')
  mkdirSync(zsh, { recursive: true, mode: 0o700 })
  for (const [name, text] of Object.entries(ZSH_FILES)) {
    writeFileSync(join(zsh, name), text, { mode: 0o600 })
  }
  writeFileSync(join(dir, 'bash-init.sh'), BASH_INIT, { mode: 0o600 })
  if (platform !== 'win32') return
  writeFileSync(join(dir, 'bash-init-win.sh'), BASH_INIT_WINDOWS, { mode: 0o600 })
  writeFileSync(join(dir, 'pwsh-init.ps1'), PWSH_INIT, { mode: 0o600 })
}

let written: string | null | undefined

export function defaultIntegrationDir(): string | null {
  if (written !== undefined) return written
  try {
    const dir = mkdtempSync(join(tmpdir(), 'holi-shell-'))
    writeShellIntegration(dir)
    written = dir
  } catch (err) {
    console.error('[terminal] shell integration not written:', err)
    written = null
  }
  return written
}

const isWslLauncher = (shell: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' && /[\\/](system32|sysnative|windowsapps)[\\/]/i.test(shell)

function shellName(shell: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return posix.basename(shell)
  return shellTitle(shell, platform).toLowerCase()
}

const psQuote = (text: string): string => text.replaceAll("'", "''")

export function shellLaunch(
  shell: string,
  env: Record<string, string>,
  dir: string | null,
  platform: NodeJS.Platform = process.platform,
): ShellLaunch {
  const name = shellName(shell, platform)
  const windows = platform === 'win32'
  if (dir !== null && name === 'zsh' && platform !== 'win32') {
    return {
      args: ['-l'],
      env: {
        [USER_ZDOTDIR]: env.ZDOTDIR || env.HOME || '',
        ZDOTDIR: posix.join(dir, 'zsh'),
      },
    }
  }
  if (dir !== null && name === 'bash' && !isWslLauncher(shell, platform)) {
    const init = windows
      ? win32.join(dir, 'bash-init-win.sh').replaceAll('\\', '/')
      : posix.join(dir, 'bash-init.sh')
    return { args: ['--init-file', init], env: {} }
  }
  if (windows) {
    if (name === 'pwsh' || name === 'powershell') {
      if (dir === null) return { args: ['-NoLogo'], env: {} }
      const script = win32.join(dir, 'pwsh-init.ps1')
      return {
        args: [
          '-NoLogo',
          '-NoExit',
          '-Command',
          `Invoke-Expression ([System.IO.File]::ReadAllText('${psQuote(script)}'))`,
        ],
        env: {},
      }
    }
    if (name === 'cmd' || name === 'wsl') return { args: [], env: {} }
  }
  return { args: ['-l'], env: {} }
}
