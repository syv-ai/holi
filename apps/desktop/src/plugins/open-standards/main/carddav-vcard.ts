import ICAL from 'ical.js'
import type { ResourceContact, ResourceContactAddress } from '../../../main/plugin-api'

export function readVCard(
  text: string,
  scope: { vault: string; provider: string; account: string },
  addressBookId: string,
  id: string,
): ResourceContact | null {
  let component: ICAL.Component
  try {
    component = new ICAL.Component(ICAL.parse(text))
  } catch {
    return null
  }
  if (component.name.toLowerCase() !== 'vcard') return null
  const formatted = component.getFirstPropertyValue('fn')
  const name = typeof formatted === 'string' ? formatted.trim() : ''
  const addresses = component
    .getAllProperties('email')
    .flatMap((property): ResourceContactAddress[] => {
      const value = property.getFirstValue()
      if (typeof value !== 'string' || !value.trim()) return []
      const types = property.getParameter('type')
      const list = Array.isArray(types) ? types : types ? [types] : []
      const type = list
        .map(String)
        .find((item) => /^(home|work)$/i.test(item))
        ?.toLowerCase()
      return [{ address: value.trim(), ...(type ? { type } : {}) }]
    })
  if (!name || !addresses.length) return null
  const phoneNumbers = component.getAllProperties('tel').flatMap((property) => {
    const value = property.getFirstValue()
    return typeof value === 'string' && value.trim() ? [value.trim()] : []
  })
  return {
    ...scope,
    id,
    parentId: addressBookId,
    name,
    addresses,
    ...(phoneNumbers.length ? { phoneNumbers } : {}),
  }
}
