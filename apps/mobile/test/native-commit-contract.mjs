import { spawnSync } from 'node:child_process'

/** Run native host commit command and surface its structured public result. */
export function runNativeCommit(binary, root, metadata, env = process.env, identity = {}) {
  const result = spawnSync(
    binary,
    [
      'commit-working-copy',
      root,
      identity.remote ?? 'fixture/vault',
      identity.branch ?? 'fixture-start',
      JSON.stringify(metadata),
    ],
    {
      env,
      encoding: 'utf8',
      timeout: 15000,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${result.stdout}\n${result.stderr}`)
  const line = result.stdout.trim().split('\n').at(-1)
  if (!line) throw new Error('Native host returned no commit result')
  return JSON.parse(line)
}
