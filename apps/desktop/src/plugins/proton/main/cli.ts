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

export async function executable(): Promise<string> {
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

function run(file: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Proton profile check was cancelled.'))
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('PROTON_')) delete env[key]
    const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    let output = ''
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
      error ? reject(error) : resolve(output)
    }
    const abort = () => {
      stop()
      finish(new Error('Proton profile check was cancelled.'))
    }
    const timer = setTimeout(() => {
      stop()
      finish(new Error('Proton CLI timed out. Retry the profile check.'))
    }, timeout)
    timer.unref()
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBuffer) {
        stop()
        finish(new Error('Proton CLI returned too much data.'))
        return
      }
      output += chunk.toString('utf8')
    })
    child.once('error', () => finish(new Error('Could not start proton-cli.')))
    child.once('close', (code) =>
      code === 0 ? finish() : finish(new Error('Proton CLI command failed.')),
    )
  })
}

export async function verifyCliVersion(signal?: AbortSignal): Promise<string> {
  const file = await executable()
  let output: string
  try {
    output = await run(file, ['--version'], signal)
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
  if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
  const file = await executable()
  let versionOutput: string
  try {
    versionOutput = await run(file, ['--version'], signal)
  } catch (error) {
    if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
    if (error instanceof Error && error.message.includes('timed out')) throw error
    throw new Error('Install proton-cli 5.11.0, then try again.')
  }
  if (parseVersion(versionOutput) !== PROTON_CLI_VERSION)
    throw new Error('Install proton-cli 5.11.0 to connect this profile.')
  if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
  let output: string
  try {
    output = await run(
      file,
      ['--no-log', '--no-input', '--output', 'json', '--profile', profile, 'account', 'get'],
      signal,
    )
  } catch (error) {
    if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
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
