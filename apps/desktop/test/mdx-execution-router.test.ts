import { describe, expect, test } from 'vitest'
import { rig } from './fixtures/mdx-router'

describe('MDX execution router ownership', () => {
  test('rejects invalid bounds before an execution can be created', async () => {
    const app = await rig()
    await expect(
      app.caller.mdxTrust.createExecution({
        lease: 'a'.repeat(64),
        generation: 1,
        id: 'b'.repeat(64),
        bounds: { x: 0, y: 0, width: Infinity, height: 20 },
      }),
    ).rejects.toThrow()
  })
})
