export function releaseReactTimings(): () => void {
  const observer = new PerformanceObserver((batch) => {
    const names = new Set<string>()
    for (const entry of batch.getEntries()) {
      const { devtools } = (entry as PerformanceMeasure).detail ?? {}
      if (devtools?.track === 'Components ⚛' || devtools?.trackGroup === 'Scheduler ⚛') {
        names.add(entry.name)
      }
    }
    for (const name of names) performance.clearMeasures(name)
  })
  observer.observe({ type: 'measure', buffered: true })
  return () => observer.disconnect()
}
