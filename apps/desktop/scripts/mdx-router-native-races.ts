import assert from 'node:assert/strict'
import type { createRouter } from '../src/main/router'
import { toEnvelope } from '../src/main/trpc-call'

type Routes = ReturnType<ReturnType<typeof createRouter>['createCaller']>

/** Exercise the same router and native compiler used by the visible fixture. */
export async function exerciseRouterNativeRaces(options: {
  routes: Routes
  remote: string
  alternateRemote: string
  source: string
  rawOrigin: string
  selectAccount(id: number): Promise<void>
  holdExternal(): { admitted: Promise<void>; release(): void }
}) {
  const { routes, remote, alternateRemote, source, rawOrigin, selectAccount, holdExternal } =
    options
  const mdx = routes.mdxTrust
  const path = 'notes/probe.mdx'
  const cancelled = /abort|cancel|supersed|unavailable|invalidated|context|owner/i
  const acquire = async () => {
    let state = await mdx.status({ remote })
    assert(state.context, 'Current router context unavailable')
    if (!state.trusted) {
      await mdx.approve({ remote, context: state.context })
      state = await mdx.status({ remote })
    }
    assert(state.context)
    return mdx.acquireDiagnosticsLease({ remote, path, context: state.context })
  }
  const prepare = async () => {
    const owner = await acquire()
    try {
      const state = await mdx.externalResources(owner)
      if (!state.approved.some((grant) => grant.origin === rawOrigin)) {
        await mdx.compile({ ...owner, generation: 1, source })
        const pending = (await mdx.externalResources(owner)).pending.find(
          (request) => request.origin === rawOrigin,
        )
        assert(pending, 'Expected a fresh raw-origin consent request')
        await mdx.approveExternalResource({ ...owner, requestId: pending.id })
      }
    } finally {
      await mdx.releaseDiagnosticsLease(owner)
    }
    return acquire()
  }
  const cases: Array<[string, (() => Promise<void>) | null]> = [
    [
      'account A-B-A',
      async () => {
        await selectAccount(508)
        await selectAccount(507)
      },
    ],
    [
      'vault A-B-A',
      async () => {
        await routes.vaults.open({ remote: alternateRemote })
        await routes.vaults.open({ remote })
      },
    ],
    [
      'document replacement',
      async () => {
        await routes.files.write({
          remote,
          path,
          bytes: new Uint8Array(Buffer.from('# Replacement\n')),
        })
      },
    ],
    ['new request generation', null],
  ]
  const results: Array<{ name: string; staleRejected: boolean; freshSucceeded: boolean }> = []
  for (const [name, transition] of cases) {
    const owner = await prepare()
    const held = holdExternal()
    const pending = toEnvelope(mdx.compile({ ...owner, generation: 1, source }))
    try {
      await Promise.race([
        held.admitted,
        pending.then((result) => {
          throw new Error(
            'External inspection did not reach the native hold: ' + JSON.stringify(result),
          )
        }),
      ])
      if (transition) await transition()
      else
        assert.deepEqual(
          await mdx.compile({ ...owner, generation: 2, source: '# New current source\n' }),
          [],
        )
      held.release()
      const retired = await pending
      assert(
        !retired.ok && cancelled.test(retired.message),
        name + ': stale external result survived',
      )
      if (transition) await assert.rejects(mdx.externalResources(owner), cancelled)
      const fresh = await acquire()
      try {
        assert.deepEqual(
          await mdx.compile({ ...fresh, generation: 1, source: '# Fresh current work\n' }),
          [],
        )
      } finally {
        await mdx.releaseDiagnosticsLease(fresh)
      }
      results.push({ name, staleRejected: true, freshSucceeded: true })
    } finally {
      held.release()
      await pending
      await mdx.releaseDiagnosticsLease(owner)
    }
  }
  return results
}
