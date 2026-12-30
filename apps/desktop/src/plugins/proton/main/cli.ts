import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  PROTON_CLI_VERSION,
  parseAccount,
  parseVersion,
  validProfile,
  type ProtonAccount,
} from '../shared/cli'

const exec = promisify(execFile)
const timeout = 8_000
const maxBuffer = 65_536

type Run = (args: string[], signal?: AbortSignal) => Promise<string>

export function createProtonCliAdapter(run: Run) {
  return async (profile: string, signal?: AbortSignal): Promise<ProtonAccount> => {
    if (!validProfile(profile)) throw new Error('Enter a valid Proton profile name.')
    if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
    let versionOutput: string
    try {
      versionOutput = await run(['--version'], signal)
    } catch {
      if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
      throw new Error('Install proton-cli 5.11.0, then try again.')
    }
    if (parseVersion(versionOutput) !== PROTON_CLI_VERSION)
      throw new Error('Install proton-cli 5.11.0 to connect this profile.')
    if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
    let output: string
    try {
      output = await run(
        ['--no-log', '--no-input', '--output', 'json', '--profile', profile, 'account', 'get'],
        signal,
      )
    } catch {
      if (signal?.aborted) throw new Error('Proton profile check was cancelled.')
      throw new Error(
        'This Proton profile is signed out or its session expired. Sign in with proton-cli and retry.',
      )
    }
    const account = parseAccount(output, profile)
    if (!account)
      throw new Error(
        'The Proton profile returned an invalid or locked account response. Check its session and retry.',
      )
    return account
  }
}

export const inspectProfile = createProtonCliAdapter(async (args, signal) => {
  const { stdout } = await exec('proton', args, {
    timeout,
    maxBuffer,
    signal,
    encoding: 'utf8',
    windowsHide: true,
  })
  return stdout
})
