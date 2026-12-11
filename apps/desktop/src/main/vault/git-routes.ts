import { mergeCommentsText, mergeRecordText, type SnapshotClaim } from '@holi/shared'
import type { BridgeServer } from '../bridge/server'
import { PRE_COMMIT_TRANSFORM, type VaultPreCommit } from './hooks/pre-commit'
import { runPreCommit, type Transform } from './hooks/runner'
import { stagedChanges } from './hooks/staged'
import { readHookSettings, vaultTransforms } from './hooks/transforms'

export interface GitRoutesDeps {
  rootFor(remote: string): Promise<string | null>
  claims(root: string): Promise<readonly SnapshotClaim[]>
  transforms(root: string): Promise<readonly (Transform & { default: boolean })[]>
  preCommit?: Pick<VaultPreCommit, 'transform'>
  tellSession?(remote: string, job: string, text: string): Promise<unknown>
  log?: (msg: string) => void
}

const JOB = /^[0-9a-f]{8}$/

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function registerGitRoutes(
  server: Pick<BridgeServer, 'route'>,
  deps: GitRoutesDeps,
): () => void {
  const log = deps.log ?? ((msg: string) => console.error(`[pre-commit] ${msg}`))
  const undo = [
    server.route('/hooks/pre-commit', {
      body: 'discard',
      async handle(remote, query) {
        const json = (value: unknown) => ({
          status: 200,
          body: JSON.stringify(value),
          contentType: 'application/json',
        })
        try {
          const root = await deps.rootFor(remote)
          if (root === null) return json({ changed: [], failed: [] })
          const job = query.get('job') ?? ''
          const tell = deps.tellSession
          const notify =
            tell !== undefined && JOB.test(job)
              ? (summary: string) =>
                  void tell(
                    remote,
                    job,
                    `Holi's pre-commit transforms on your commit:\n${summary}`,
                  ).catch((error: unknown) =>
                    log(`could not tell session ${job}: ${message(error)}`),
                  )
              : undefined
          const plugins = await deps.transforms(root)
          const own = deps.preCommit?.transform(remote)
          const result = await runPreCommit(root, await stagedChanges(root), {
            settings: {
              ...Object.fromEntries(plugins.map((t) => [t.name, t.default])),
              ...(await readHookSettings(root)),
              [PRE_COMMIT_TRANSFORM]: true,
            },
            transforms: [
              ...vaultTransforms(await deps.claims(root), plugins),
              ...(own === undefined ? [] : [own]),
            ],
            ...(notify === undefined ? {} : { notify }),
          })
          return json({ changed: result.changed, failed: result.failed })
        } catch (error) {
          return json({ changed: [], failed: [{ error: message(error) }] })
        }
      },
    }),
    server.route('/merge/record', {
      body: 'text',
      handle(_remote, _query, body) {
        const fields = new URLSearchParams(body)
        const base = fields.get('base') ?? ''
        const out = mergeRecordText(
          base === '' ? null : base,
          fields.get('ours') ?? '',
          fields.get('theirs') ?? '',
        )
        return out.ok ? { status: 200, body: out.text } : { status: 409, body: out.reason }
      },
    }),
    server.route('/merge/comments', {
      body: 'text',
      handle(_remote, _query, body) {
        const fields = new URLSearchParams(body)
        const base = fields.get('base') ?? ''
        const out = mergeCommentsText(
          base === '' ? null : base,
          fields.get('ours') ?? '',
          fields.get('theirs') ?? '',
        )
        return out.ok ? { status: 200, body: out.text } : { status: 409, body: out.reason }
      },
    }),
  ]
  return () => undo.forEach((u) => u())
}
