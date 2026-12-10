export function canonicalIanaZone(value: string | null | undefined): string | null {
  if (!value || !/^[a-z][a-z\d_+./-]*$/i.test(value)) return null
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    return null
  }
}
