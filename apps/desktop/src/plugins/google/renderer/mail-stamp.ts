function parsed(iso: string): Date | null {
  if (iso === '') return null
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

function timeOf(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function listStamp(iso: string, now: Date = new Date()): string {
  const date = parsed(iso)
  if (date === null) return ''

  const time = timeOf(date)
  if (date.toDateString() === now.toDateString()) return `Today ${time}`

  const sameYear = date.getFullYear() === now.getFullYear()
  const day = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })
  return `${day} ${time}`
}

export function messageStamp(iso: string): string {
  const date = parsed(iso)
  if (date === null) return ''
  const day = date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  return `${day}, ${timeOf(date)}`
}
