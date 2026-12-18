import { VAULT_SETTING_DESCRIPTORS, type PluginSettings } from '@holi/shared'

const ACTS = ['greeting', 'naming', 'plugins', 'settings', 'threshold'] as const
export type Act = (typeof ACTS)[number]
type View = 'form' | 'join'
export type Mode = 'first-run' | 'add-vault'

export interface OnboardingState {
  act: Act
  view: View
  name: string
  owner: string
  error: string | null
  submitting: boolean
  settings: Record<string, unknown>
}

export const slugify = (s: string): string =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

export const startingAct = (mode: Mode): Act => (mode === 'first-run' ? 'greeting' : 'naming')

const actIndex = (act: Act): number => ACTS.indexOf(act)

export const actsFor = (mode: Mode): readonly Act[] => ACTS.slice(actIndex(startingAct(mode)))

export const initialState = (mode: Mode, owner: string): OnboardingState => ({
  act: startingAct(mode),
  view: 'form',
  name: '',
  owner,
  error: null,
  submitting: false,
  settings: Object.fromEntries(VAULT_SETTING_DESCRIPTORS.map((d) => [d.key, d.default])),
})

export const DEFAULT_VAULT_NAME = 'holi-vault'

export const vaultSlug = (name: string): string =>
  name.trim() === '' ? DEFAULT_VAULT_NAME : slugify(name)

export const canAdvance = (s: OnboardingState): boolean => {
  if (s.act === 'naming') return vaultSlug(s.name).length > 0
  return s.act !== 'threshold'
}

/** @public */
export const atFloor = (s: OnboardingState, mode: Mode): boolean =>
  s.view === 'form' && s.act === startingAct(mode)

export type Action =
  | { type: 'advance' }
  | { type: 'back'; mode: Mode }
  | { type: 'toJoin' }
  | { type: 'toForm' }
  | { type: 'setName'; name: string }
  | { type: 'setOwner'; owner: string }
  | { type: 'setSetting'; key: string; value: unknown }
  | { type: 'setPlugin'; id: string; on: boolean; byDefault: boolean }
  | { type: 'submitStart' }
  | { type: 'created' }
  | { type: 'createFailed'; error: string }
  | { type: 'failInPlace'; error: string }

export const reduce = (s: OnboardingState, a: Action): OnboardingState => {
  switch (a.type) {
    case 'advance': {
      if (!canAdvance(s)) return s
      return { ...s, act: ACTS[actIndex(s.act) + 1]!, error: null }
    }
    case 'back': {
      if (s.view === 'join') return { ...s, view: 'form', error: null }
      const floor = actIndex(startingAct(a.mode))
      return { ...s, act: ACTS[Math.max(floor, actIndex(s.act) - 1)]!, error: null }
    }
    case 'toJoin':
      return { ...s, view: 'join', error: null }
    case 'toForm':
      return { ...s, view: 'form' }
    case 'setName':
      return { ...s, name: a.name }
    case 'setOwner':
      return { ...s, owner: a.owner }
    case 'setSetting':
      return { ...s, settings: { ...s.settings, [a.key]: a.value } }
    case 'setPlugin': {
      const current = s.settings.plugins as PluginSettings
      const vault = { ...current.vault }
      if (a.on === a.byDefault) delete vault[a.id]
      else vault[a.id] = a.on
      return { ...s, settings: { ...s.settings, plugins: { ...current, vault } } }
    }
    case 'submitStart':
      return { ...s, submitting: true, error: null }
    case 'created':
      return { ...s, submitting: false, error: null }
    case 'createFailed':
      return { ...s, act: 'naming', view: 'form', submitting: false, error: a.error }
    case 'failInPlace':
      return { ...s, submitting: false, error: a.error }
    default:
      return s
  }
}
