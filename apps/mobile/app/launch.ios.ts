export type MobileLaunchMode = 'production' | 'compatibility' | 'fixture'

export function selectMobileLaunch(
  env: Record<string, string | null | undefined>,
): MobileLaunchMode {
  if (env.HOLI_MOBILE_LAUNCH === 'compatibility') return 'compatibility'
  if (env.HOLI_MOBILE_LAUNCH === 'shell-fixture') {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        env.HOLI_MOBILE_SHELL_FIXTURE_RUN_ID ?? '',
      )
    )
      throw new Error('Invalid shell fixture launch configuration')
    return 'fixture'
  }
  if (
    env.HOLI_MOBILE_LAUNCH !== undefined &&
    env.HOLI_MOBILE_LAUNCH !== null &&
    env.HOLI_MOBILE_LAUNCH !== ''
  )
    throw new Error('Unsupported mobile launch mode')
  return 'production'
}
