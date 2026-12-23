import type { EventEmitter } from 'node:events'

export function onAutomationPowerChange(
  powerMonitor: EventEmitter,
  listener: (state: 'suspend' | 'resume') => void,
): () => void {
  let active = true
  const suspend = () => {
    if (active) listener('suspend')
  }
  const resume = () => {
    if (active) listener('resume')
  }
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
  return () => {
    active = false
    powerMonitor.removeListener('suspend', suspend)
    powerMonitor.removeListener('resume', resume)
  }
}
