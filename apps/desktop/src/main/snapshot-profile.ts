/** Numeric-only diagnostics for disposable, unpackaged demo profiling. */
export type SnapshotMetric =
  'scans' | 'publications' | 'invalidations' | 'reconciliations' | 'pluginSnapshots'
type Observation = { count: number; totalMs: number; maxMs: number; estimatedBytes: number }
type Profile = Record<SnapshotMetric, Observation>
const fresh = (): Profile =>
  Object.fromEntries(
    ['scans', 'publications', 'invalidations', 'reconciliations', 'pluginSnapshots'].map((key) => [
      key,
      { count: 0, totalMs: 0, maxMs: 0, estimatedBytes: 0 },
    ]),
  ) as Profile

export let snapshotProfileEnabled = false

/** Enable diagnostics only after the actual demo profile has been accepted. */
export function configureSnapshotProfile(isPackaged: boolean, demoActivated: boolean): void {
  snapshotProfileEnabled =
    !isPackaged &&
    demoActivated &&
    process.env.HOLI_SNAPSHOT_PROFILE === '1' &&
    process.env.HOLI_DEMO_PROFILE !== undefined &&
    process.env.HOLI_DEMO_PROFILE !== ''
  if (snapshotProfileEnabled)
    Object.assign(globalThis, { __HOLI_SNAPSHOT_PROFILE__: snapshotProfile })
}

let profile = fresh()

export function recordSnapshotMetric(
  metric: SnapshotMetric,
  durationMs: number,
  estimatedBytes = 0,
): void {
  if (!snapshotProfileEnabled) return
  const value = profile[metric]
  value.count++
  value.totalMs += durationMs
  value.maxMs = Math.max(value.maxMs, durationMs)
  value.estimatedBytes += estimatedBytes
}

/** Read detached values, or reset all counters at a measurement phase boundary.
 * @public Exported for the diagnostic interface tests. */
export function snapshotProfile(action: 'read' | 'reset' = 'read'): Profile | null {
  if (!snapshotProfileEnabled) return null
  if (action === 'reset') profile = fresh()
  return structuredClone(profile)
}
if (snapshotProfileEnabled)
  Object.assign(globalThis, { __HOLI_SNAPSHOT_PROFILE__: snapshotProfile })
