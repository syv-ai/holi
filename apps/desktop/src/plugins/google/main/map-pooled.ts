export async function mapPooled<T, R>(
  values: readonly T[],
  size: number,
  work: (value: T) => Promise<R>,
): Promise<R[]> {
  const result = new Array<R>(values.length)
  let next = 0
  let failed = false
  let failure: unknown

  await Promise.all(
    Array.from({ length: Math.min(size, values.length) }, async () => {
      for (;;) {
        if (failed) return
        const index = next
        if (index >= values.length) return
        next += 1
        try {
          result[index] = await work(values[index]!)
        } catch (error) {
          if (!failed) {
            failed = true
            failure = error
          }
          return
        }
      }
    }),
  )

  if (failed) throw failure
  return result
}
