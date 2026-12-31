import { ProviderSyncError } from '../../../main/plugin-api'
import { spawn } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import {
  PROTON_CLI_VERSION,
  parseAccount,
  parseVersion,
  validProfile,
  type ProtonAccount,
} from '../shared/cli'

const timeout = 8_000
const maxBuffer = 65_536

async function executable(): Promise<string> {
  const names =
    process.platform === 'win32' ? ['proton-cli.exe', 'proton.exe'] : ['proton-cli', 'proton']
  const paths = [
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .flatMap((dir) => names.map((name) => join(dir, name))),
    ...names.map((name) => join(homedir(), '.local', 'bin', name)),
    ...names.map((name) => join(homedir(), '.cargo', 'bin', name)),
    ...names.map((name) => join('/usr/local/bin', name)),
    ...names.map((name) => join('/opt/homebrew/bin', name)),
  ]
  for (const candidate of [...new Set(paths)]) {
    try {
      await access(candidate)
      return await realpath(candidate)
    } catch {}
  }
  throw new Error('Install proton-cli 5.11.0, then try again.')
}

function run(
  file: string,
  args: string[],
  signal?: AbortSignal,
  {
    input,
    limit = maxBuffer,
    mail = false,
    write = false,
  }: { input?: string; limit?: number; mail?: boolean; write?: boolean } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Proton profile check was cancelled.'))
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('PROTON_')) delete env[key]
    const child = spawn(file, args, {
      env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const output: Buffer[] = []
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
    const failed = (
      message: string,
      code:
        | 'unavailable'
        | 'not-found'
        | 'conflict'
        | 'revoked'
        | 'permission-denied'
        | 'offline'
        | 'rate-limited' = 'unavailable',
    ) =>
      mail
        ? new ProviderSyncError(
            write
              ? {
                  code: 'uncertain',
                  message: 'Proton did not confirm the change. Check Proton before trying again.',
                }
              : {
                  code,
                  message: code === 'revoked' ? 'Reconnect Proton to resume.' : message,
                  ...(code === 'rate-limited' ? { retryAfterMs: 120_000 } : {}),
                },
          )
        : new Error(message)
    let size = 0
    let settled = false
    const stop = () => {
      child.kill('SIGTERM')
      const killer = setTimeout(() => child.kill('SIGKILL'), 250)
      killer.unref()
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      error ? reject(error) : resolve(Buffer.concat(output, size))
    }
    const abort = () => {
      stop()
      finish(failed('Proton request was cancelled.'))
    }
    const timer = setTimeout(() => {
      stop()
      finish(failed('Proton CLI timed out.'))
    }, timeout)
    timer.unref()
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        stop()
        finish(failed('Proton CLI returned too much data.'))
        return
      }
      output.push(chunk)
    })
    child.once('error', () => finish(new Error('Could not start proton-cli.')))
    child.once('close', (code) => {
      const at = args.indexOf('--profile')
      const profile = at >= 0 ? args[at + 1] : undefined
      const diagnostic = stderr.trimStart().split(/\r?\n/u, 1)[0]
      const expired =
        profile &&
        (diagnostic === 'Error: Profile "' + profile + '" is not signed in.' ||
          diagnostic === 'Error: The session of profile "' + profile + '" has expired.')
      return code === 0
        ? finish()
        : finish(
            failed(
              'Proton CLI command failed.',
              code === 2
                ? expired
                  ? 'revoked'
                  : 'permission-denied'
                : code === 3
                  ? 'not-found'
                  : code === 4
                    ? 'conflict'
                    : code === 5
                      ? /\[HTTP 429\]|rate.?limit|too many requests|retry-after/iu.test(stderr)
                        ? 'rate-limited'
                        : 'offline'
                      : 'unavailable',
            ),
          )
    })
  })
}

export async function verifyCliVersion(signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) throw new Error('Proton sign-in was cancelled.')
  const file = await executable()
  let output: string
  try {
    output = (await run(file, ['--version'], signal)).toString('utf8')
  } catch (error) {
    if (signal?.aborted) throw new Error('Proton sign-in was cancelled.')
    if (error instanceof Error && error.message.includes('timed out')) throw error
    throw new Error('Install proton-cli 5.11.0, then try again.')
  }
  if (parseVersion(output) !== PROTON_CLI_VERSION)
    throw new Error('Install proton-cli 5.11.0 to connect Proton.')
  return file
}

export async function inspectProfile(
  profile: string,
  signal?: AbortSignal,
): Promise<ProtonAccount> {
  if (!validProfile(profile)) throw new Error('Enter a valid Proton profile name.')
  return inspectWith(await verifyCliVersion(signal), profile, signal)
}

async function inspectWith(
  file: string,
  profile: string,
  signal?: AbortSignal,
): Promise<ProtonAccount> {
  if (!validProfile(profile)) throw new Error('Enter a valid Proton profile name.')
  let output: string
  try {
    output = (
      await run(
        file,
        ['--no-log', '--no-input', '--output', 'json', '--profile', profile, 'account', 'get'],
        signal,
        { mail: true },
      )
    ).toString('utf8')
  } catch (error) {
    if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
    if (error instanceof ProviderSyncError) throw error
    if (error instanceof Error && error.message.includes('timed out')) throw error
    throw new Error(
      'This Proton profile is signed out or its session expired. Connect Proton again.',
    )
  }
  const account = parseAccount(output, profile)
  if (!account)
    throw new Error(
      'The Proton profile returned an invalid or locked account response. Check its session and retry.',
    )
  return account
}

export async function protonMail(
  identity: Pick<ProtonAccount, 'profile' | 'id'>,
  args: string[],
  signal: AbortSignal,
  options: { input?: string; write?: boolean; binary?: boolean } = {},
): Promise<unknown> {
  return protonCommand(identity, 'mail', args, signal, options)
}

export async function protonCommand(
  identity: Pick<ProtonAccount, 'profile' | 'id'>,
  service: 'mail' | 'calendar' | 'contacts',
  args: string[],
  signal: AbortSignal,
  options: { input?: string; write?: boolean; binary?: boolean } = {},
): Promise<unknown> {
  const file = await verifyCliVersion(signal)
  const account = await inspectWith(file, identity.profile, signal)
  if (account.id !== identity.id)
    throw new ProviderSyncError({
      code: 'revoked',
      message: 'The Proton profile identity changed. Reconnect Proton.',
    })
  const output = await run(
    file,
    [
      '--no-log',
      '--no-color',
      '--no-input',
      '--full-ids',
      '--output',
      options.binary ? 'text' : 'json',
      '--profile',
      identity.profile,
      ...(options.write ? ['--yes'] : []),
      service,
      ...args,
    ],
    signal,
    {
      ...options,
      mail: true,
      limit: options.binary ? 25 * 1024 * 1024 : 4 * 1024 * 1024,
    },
  )
  if (options.binary) return output
  try {
    const text = output.toString('utf8')
    if (args[1] === 'get' && args.includes('--dry-run')) {
      const [document, ...previews] = text.trim().split(/(?<=\n[}])\n(?=[{])/u)
      for (const preview of previews) {
        const receipt = JSON.parse(preview)
        if (receipt.dry_run !== true || receipt.action !== 'updated' || receipt.kind !== 'event')
          throw new Error('Unexpected read preview')
      }
      return JSON.parse(document!) as unknown
    }
    return JSON.parse(text) as unknown
  } catch {
    throw new ProviderSyncError(
      options.write
        ? {
            code: 'uncertain',
            message: 'Proton did not confirm the change. Check Proton before trying again.',
          }
        : {
            code: 'unavailable',
            message:
              service === 'mail'
                ? 'Proton returned invalid mail data.'
                : service === 'calendar'
                  ? 'Proton returned invalid calendar data.'
                  : 'Proton returned invalid contact data.',
          },
    )
  }
}

export function mailId(id: unknown): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{86}==$/.test(id))
    throw new ProviderSyncError({
      code: 'invalid-input',
      message: 'A full Proton mail ID is required.',
    })
  return id
}
