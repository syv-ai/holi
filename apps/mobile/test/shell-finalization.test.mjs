import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runIOSLifecycle } from '../scripts/ios-run-lifecycle.mjs'
import { finalizeShellResources } from '../scripts/shell-simulator.mjs'

const roots = []
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)
const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-shell-finalize-'))
  roots.push(root)
  const buildRoot = join(root, 'owned-build')
  await mkdir(buildRoot)
  await writeFile(join(buildRoot, 'owned'), 'fixture')
  await writeFile(join(root, 'unrelated'), 'preserve')
  return { root, buildRoot }
}

describe('shell acceptance finalization', () => {
  it('retains the build when fixture drainage fails and preserves unrelated files', async () => {
    const { root, buildRoot } = await setup()
    await expect(
      runIOSLifecycle(
        {
          runId: 'failed-fixture',
          writeReceipt: async () => {},
          finalize: (context) =>
            finalizeShellResources({
              ...context,
              buildRoot,
              fixture: {
                close: async () => {
                  throw new Error('Backend drain unconfirmed')
                },
              },
            }),
        },
        async () => {},
      ),
    ).rejects.toThrow()
    expect(await readFile(join(buildRoot, 'owned'), 'utf8')).toBe('fixture')
    expect(await readFile(join(root, 'unrelated'), 'utf8')).toBe('preserve')
  })

  it('removes only the owned build after confirmed fixture drainage', async () => {
    const { root, buildRoot } = await setup()
    await runIOSLifecycle(
      {
        runId: 'completed',
        writeReceipt: async () => {},
        finalize: (context) =>
          finalizeShellResources({
            ...context,
            buildRoot,
            fixture: { close: async () => {} },
            device: { cleanup: async () => ({ simulatorRemoved: true }) },
          }),
      },
      async () => {},
    )
    await expect(readFile(join(buildRoot, 'owned'))).rejects.toThrow()
    expect(await readFile(join(root, 'unrelated'), 'utf8')).toBe('preserve')
  })
})
