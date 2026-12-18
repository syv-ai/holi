import { TRPCClientError, type TRPCLink } from '@trpc/client'
import { observable } from '@trpc/server/observable'
import type { AppRouter } from '../../../main/router'

export interface TrpcOpWire {
  path: string
  type: 'query' | 'mutation' | 'subscription'
  input: unknown
}

export type TrpcEnvelope =
  { ok: true; data: unknown } | { ok: false; message: string; code?: string }

export type TrpcInvoke = (op: TrpcOpWire) => Promise<TrpcEnvelope>

function errorFrom(envelope: { message: string; code?: string }): TRPCClientError<AppRouter> {
  if (envelope.code === undefined) return TRPCClientError.from(new Error(envelope.message))
  return TRPCClientError.from({
    error: {
      code: TRPC_ERROR_CODE,
      message: envelope.message,
      data: { code: envelope.code },
    },
  } as never)
}

const TRPC_ERROR_CODE = -32603

export function ipcLink(invoke: TrpcInvoke): TRPCLink<AppRouter> {
  return () =>
    ({ op }) =>
      observable((observer) => {
        invoke({ path: op.path, type: op.type, input: op.input }).then(
          (envelope) => {
            if (envelope.ok) {
              observer.next({ result: { data: envelope.data } })
              observer.complete()
            } else {
              observer.error(errorFrom(envelope))
            }
          },
          (err) => observer.error(TRPCClientError.from(err as Error)),
        )
      })
}
