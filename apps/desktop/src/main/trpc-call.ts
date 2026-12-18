import type { AnyRouter } from '@trpc/server'

export interface TrpcOp {
  path: string
  type: 'query' | 'mutation' | 'subscription'
  input: unknown
}

export type TrpcEnvelope =
  { ok: true; data: unknown } | { ok: false; message: string; code?: string }

type Caller = Record<string, unknown>

export async function callProcedure(router: AnyRouter, op: TrpcOp): Promise<unknown> {
  if (op.type === 'subscription') {
    throw new Error(`subscriptions do not cross the IPC seam: ${op.path}`)
  }
  const caller = router.createCaller({}) as unknown as Caller
  const target = op.path.split('.').reduce<unknown>((node, key) => {
    if (node === null || node === undefined) return undefined
    return (node as Caller)[key]
  }, caller)

  if (typeof target !== 'function') throw new Error(`no such procedure: ${op.path}`)
  return (target as (input: unknown) => Promise<unknown>)(op.input)
}

export async function toEnvelope(work: Promise<unknown>): Promise<TrpcEnvelope> {
  try {
    return { ok: true, data: await work }
  } catch (err) {
    const code = (err as { code?: unknown }).code
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      ...(typeof code === 'string' ? { code } : {}),
    }
  }
}
