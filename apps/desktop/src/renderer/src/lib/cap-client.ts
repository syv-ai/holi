import type { Door } from '../../../main/capabilities/registry'
import { trpc } from './trpc'

interface UiEntry {
  doors: readonly Door[]
  params(raw: unknown): unknown
  run(...args: never[]): Promise<unknown>
}

type Omittable<P> = undefined extends P
  ? true
  : null extends P
    ? true
    : Record<string, never> extends P
      ? true
      : false

type Result<E extends UiEntry> = E['run'] extends (...args: never[]) => infer R ? Awaited<R> : never

type Verb<E extends UiEntry> =
  Omittable<ReturnType<E['params']>> extends true
    ? (remote: string, params?: ReturnType<E['params']>) => Promise<Result<E>>
    : (remote: string, params: ReturnType<E['params']>) => Promise<Result<E>>

export type CapClient<T> = {
  [
    K in keyof T & string as K extends `${string}.${infer V}`
      ? T[K] extends UiEntry
        ? 'ui' extends T[K]['doors'][number]
          ? V
          : never
        : never
      : never
  ]: T[K] extends UiEntry ? Verb<T[K]> : never
}

export interface UiCapability<P, R> {
  doors: readonly ['ui']
  params(raw: unknown): P
  run(...args: never[]): Promise<R>
}

export function capClient<T>(namespace: string): CapClient<T> {
  return new Proxy({} as CapClient<T>, {
    get: (_target, verb) =>
      typeof verb !== 'string' || verb === 'then'
        ? undefined
        : (remote: string, params?: unknown) =>
            trpc.cap.run.mutate({
              remote,
              name: `${namespace}.${verb}`,
              paramsJson: params === undefined ? undefined : JSON.stringify(params),
            }),
  })
}
