const PERSONAL = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'hey.com',
  'gmx.com',
  'gmx.net',
  'fastmail.com',
])

const UNDER_COUNTRY = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu'])

function siteOf(domain: string): string {
  const labels = domain.toLowerCase().split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const tld = labels[labels.length - 1]!
  const second = labels[labels.length - 2]!
  const keep = tld.length === 2 && UNDER_COUNTRY.has(second) ? 3 : 2
  return labels.slice(-keep).join('.')
}

export function senderIconUrl(email: string): string | null {
  const at = email.lastIndexOf('@')
  if (at < 0) return null
  const site = siteOf(email.slice(at + 1))
  if (!site.includes('.') || PERSONAL.has(site)) return null
  return `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=64&url=${encodeURIComponent(`https://${site}`)}`
}
