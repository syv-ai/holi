import { performance, PerformanceObserver } from 'node:perf_hooks'
import { expect, it, vi } from 'vitest'
import { releaseReactTimings } from '../react-timings'

it('releases recurring React tracks without losing other measurements or marks', async () => {
  vi.stubGlobal('performance', performance)
  vi.stubGlobal('PerformanceObserver', PerformanceObserver)
  const stop = releaseReactTimings()
  try {
    performance.mark('Render')
    performance.measure('vault-open')
    for (let i = 0; i < 2; i++) {
      performance.measure('StatusBar', { detail: { devtools: { track: 'Components ⚛' } } })
      performance.measure('Render', { detail: { devtools: { trackGroup: 'Scheduler ⚛' } } })
      await vi.waitFor(() => {
        expect(performance.getEntriesByName('StatusBar', 'measure')).toHaveLength(0)
        expect(performance.getEntriesByName('Render', 'measure')).toHaveLength(0)
      })
    }
    expect(performance.getEntriesByName('Render', 'mark')).toHaveLength(1)
    expect(performance.getEntriesByName('vault-open', 'measure')).toHaveLength(1)
  } finally {
    stop()
    performance.clearMarks('Render')
    for (const name of ['Render', 'StatusBar', 'vault-open']) performance.clearMeasures(name)
    vi.unstubAllGlobals()
  }
})
