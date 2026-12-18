import { initTRPC } from '@trpc/server'
import { describe, expect, test } from 'vitest'
import { callProcedure, toEnvelope } from '../src/main/trpc-call'
import { classifyMdxFailure, observeMdxFailure } from '../scripts/mdx-private-observation'

describe('MDX private observation', () => {
  test('classifies a retained nested compiler cause by its leaf', () => {
    const wrapper = new Error('MDX module compilation unavailable', {
      cause: new Error('compiler process exited'),
    })
    expect(classifyMdxFailure(wrapper)).toBe('unknown')
  })

  test('finds a graph deadline beneath cancellation and generic wrappers', () => {
    const error = new Error('MDX module compilation unavailable', {
      cause: new Error('MDX compilation cancelled', {
        cause: new Error('MDX dependency inspection timed out'),
      }),
    })
    expect(classifyMdxFailure(error)).toBe('graph-timeout')
  })

  test('recognizes a compiler failure without treating the public wrapper as evidence', () => {
    expect(classifyMdxFailure(new Error('MDX compilation failed'))).toBe('knowncompilerfailure')
    expect(classifyMdxFailure(new Error('MDX module compilation unavailable'))).toBe('unknown')
  })

  test('keeps the original wire refusal when the private observer fails', async () => {
    const t = initTRPC.create()
    const router = t.router({
      compile: t.procedure.mutation(() => {
        throw new Error('MDX module compilation unavailable', {
          cause: new Error('private compiler marker'),
        })
      }),
    })
    const observed = new Proxy(router, {
      get(target, property, receiver) {
        if (property !== 'createCaller') return Reflect.get(target, property, receiver)
        return (context: Parameters<typeof router.createCaller>[0]) =>
          router.createCaller(context, {
            onError({ error }) {
              observeMdxFailure(
                () => {
                  throw new Error('private observer marker')
                },
                () => ({ classification: classifyMdxFailure(error) }),
              )
            },
          })
      },
    })
    const result = await toEnvelope(
      callProcedure(observed, { path: 'compile', type: 'mutation', input: null }),
    )
    expect(result).toEqual({
      ok: false,
      message: 'MDX module compilation unavailable',
      code: 'INTERNAL_SERVER_ERROR',
    })
    expect(JSON.stringify(result)).not.toContain('private')
  })

  test('gives a graph deadline precedence over cancellation', () => {
    const controller = new AbortController()
    controller.abort(new Error('MDX dependency inspection timed out'))
    expect(classifyMdxFailure(new Error('MDX compilation cancelled'), controller.signal)).toBe(
      'graph-timeout',
    )
  })

  test('does not let failing error accessors or observers escape observation', () => {
    const error = Object.defineProperty(new Error('x'), 'message', {
      get() {
        throw new Error('private accessor')
      },
    })
    expect(() =>
      observeMdxFailure(
        () => {
          throw new Error('observer')
        },
        () => {
          classifyMdxFailure(error)
          return { event: 'inspection-error' }
        },
      ),
    ).not.toThrow()
    expect(classifyMdxFailure(error)).toBe('unknown')
  })
})
