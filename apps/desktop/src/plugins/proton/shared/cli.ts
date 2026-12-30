export const PROTON_CLI_VERSION = '5.11.0'

export type ProtonAccount = {
  profile: string
  session: 'valid'
  unlocked: boolean
  id: string
  email: string
  username: string
}

export function parseVersion(output: string): string | null {
  const match = output.trim().match(/^proton(?:-cli)?(?:\s+version)?\s+v?(\d+\.\d+\.\d+)$/i)
  return match?.[1] ?? null
}

export function parseAccount(output: string, expectedProfile: string): ProtonAccount | null {
  if (output.length > 65_536) return null
  try {
    const parsed: unknown = JSON.parse(output)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = parsed as Record<string, unknown>
    const profile = value.profile
    const session = value.session
    const unlocked = value.unlocked
    if (profile !== expectedProfile || session !== 'valid' || unlocked !== true) return null
    const record = value
    if (
      typeof record.id !== 'string' ||
      !record.id ||
      record.id.length > 256 ||
      typeof record.email !== 'string' ||
      !record.email ||
      record.email.length > 320 ||
      (record.username !== undefined &&
        (typeof record.username !== 'string' || record.username.length > 256))
    )
      return null
    return {
      profile,
      session,
      unlocked,
      id: record.id,
      email: record.email,
      username: typeof record.username === 'string' ? record.username : '',
    }
  } catch {
    return null
  }
}

export function validProfile(profile: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profile)
}
