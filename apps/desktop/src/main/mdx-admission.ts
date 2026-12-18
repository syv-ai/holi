import { withMdxConsentQuit, type MdxConsentStore } from './mdx-consent'

export function createMdxAdmission() {
  let paused = false

  return {
    isPaused: () => paused,
    async quit(options: {
      consent: Pick<MdxConsentStore, 'drain'>
      reportBlocked(error: unknown): Promise<void>
      resumed?(): void
      proceed(): Promise<boolean>
    }): Promise<boolean> {
      const wasPaused = paused
      const { resumed, ...quitOptions } = options
      return withMdxConsentQuit({
        ...quitOptions,
        pauseAdmission: () => {
          paused = true
        },
        resumeAdmission: () => {
          if (wasPaused) return
          paused = false
          resumed?.()
        },
      })
    },
  }
}
