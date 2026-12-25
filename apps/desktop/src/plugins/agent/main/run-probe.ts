import { execProgram, UnconfirmedOwnedProgramError } from '../../../main/plugin-api'

interface ProbeOptions {
  env: NodeJS.ProcessEnv
  timeoutMs: number
  cwd?: string
}

export type RunProbe = (bin: string, args: string[], opts: ProbeOptions) => Promise<string>

export const runProbe: RunProbe = (bin, args, opts) =>
  new Promise((resolve, reject) => {
    const child = execProgram(
      bin,
      args,
      {
        ...opts,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
      },
      (err, stdout, _stderr, ownership) => {
        if (ownership?.kind === 'unconfirmed') {
          reject(
            err instanceof UnconfirmedOwnedProgramError &&
              err.cause === ownership.cause &&
              err.lease === ownership.lease
              ? err
              : new UnconfirmedOwnedProgramError(ownership.cause, ownership.lease, err),
          )
        } else if (err instanceof UnconfirmedOwnedProgramError) {
          reject(err)
        } else if (process.platform === 'win32' && ownership?.kind !== 'settled') {
          reject(
            new UnconfirmedOwnedProgramError(
              new Error('Windows agent probe did not report ownership completion'),
              undefined,
              err,
            ),
          )
        } else if (err) reject(err)
        else resolve(stdout)
      },
    )
    child.stdin?.end()
  })
