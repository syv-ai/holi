import { powerMonitor } from 'electron'

export function onAutomationPowerChange(
  listener: (state: 'suspend' | 'resume') => void,
): () => void {
  const suspend = () => listener('suspend')
  const resume = () => listener('resume')
  powerMonitor.on('suspend', suspend)
  powerMonitor.on('resume', resume)
  return () => {
    powerMonitor.removeListener('suspend', suspend)
    powerMonitor.removeListener('resume', resume)
  }
}
