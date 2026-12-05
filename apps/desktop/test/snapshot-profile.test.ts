import { afterEach, expect, test, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  delete (globalThis as Record<string, unknown>).__HOLI_SNAPSHOT_PROFILE__
})

async function profile(enabled: boolean, demo = true, defaultApp = true, packaged = false) {
  vi.stubGlobal('process', {
    ...process,
    defaultApp,
    env: {
      ...process.env,
      HOLI_SNAPSHOT_PROFILE: enabled ? '1' : '0',
      HOLI_DEMO_PROFILE: demo ? '/tmp/synthetic-profile' : '',
    },
  })
  const p = await import('../src/main/snapshot-profile')
  p.configureSnapshotProfile(packaged, demo && !packaged)
  return p
}

test.each([
  [false, true, true],
  [true, false, true],
  [true, true, true, true],
])(
  'profiling requires explicit opt-in, a disposable demo, and an unpackaged launch (%s, %s, %s)',
  async (enabled, demo, defaultApp, packaged = false) => {
    const p = await profile(enabled, demo, defaultApp, packaged)
    p.recordSnapshotMetric('scans', 12)
    expect(p.snapshotProfile()).toBeNull()
    expect((globalThis as Record<string, unknown>).__HOLI_SNAPSHOT_PROFILE__).toBeUndefined()
  },
)

test('reports detached numeric summaries and resets all observations', async () => {
  const p = await profile(true)
  p.recordSnapshotMetric('scans', 12)
  p.recordSnapshotMetric('scans', 4)
  p.recordSnapshotMetric('publications', 2, 256)
  const read = p.snapshotProfile()!
  expect(read.scans).toEqual({ count: 2, totalMs: 16, maxMs: 12, estimatedBytes: 0 })
  expect(read.publications).toEqual({ count: 1, totalMs: 2, maxMs: 2, estimatedBytes: 256 })
  read.scans.count = 999
  expect(p.snapshotProfile()!.scans.count).toBe(2)
  const reset = p.snapshotProfile('reset')!
  expect(Object.values(reset).every((v) => Object.values(v).every((n) => n === 0))).toBe(true)
  expect(p.snapshotProfile()).toEqual(reset)
})
