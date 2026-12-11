import { atom } from 'jotai'
import { raise, requestAtom } from './request'

export const settingsSectionAtom = atom<string | null>(null)

export const settingsRequestAtom = requestAtom<object>()

export const openSettingsAtom = atom(null, (get, set) => {
  raise(get, set, settingsRequestAtom, {})
})

export const openSettingsSectionAtom = atom(null, (get, set, section: string) => {
  set(settingsSectionAtom, section)
  raise(get, set, settingsRequestAtom, {})
})
