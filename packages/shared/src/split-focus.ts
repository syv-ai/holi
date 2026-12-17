export const SPLIT_FOCUS_EVENTS = 'split-focus'

export const SPLIT_FOCUS_BINDINGS = [
  { id: 'split.next', spec: '⌥→', key: 'ArrowRight', code: 'ArrowRight', vim: false },
  { id: 'split.previous', spec: '⌥←', key: 'ArrowLeft', code: 'ArrowLeft', vim: false },
  { id: 'split.next', spec: '⌥L', key: 'l', code: 'KeyL', vim: true },
  { id: 'split.previous', spec: '⌥H', key: 'h', code: 'KeyH', vim: true },
] as const

export type SplitFocusKey = (typeof SPLIT_FOCUS_BINDINGS)[number]['spec']
export type SplitFocusContext = Readonly<{
  revision: string
  members: readonly string[]
  keys: readonly SplitFocusKey[]
}>
export type SplitFocusInput = Readonly<{
  type: string
  key: string
  code: string
  alt: boolean
  control: boolean
  meta: boolean
  shift: boolean
  isComposing?: boolean
  isAutoRepeat?: boolean
}>
export type NativeSplitFocus = Readonly<{
  revision: string
  source: string
  input: Readonly<{
    key: string
    code: string
    altKey: boolean
    ctrlKey: boolean
    metaKey: boolean
    shiftKey: boolean
    isComposing: boolean
    repeat: boolean
  }>
}>

export function matchNativeSplitFocus(input: SplitFocusInput, keys: readonly SplitFocusKey[]) {
  if (
    input.type !== 'keyDown' ||
    !input.alt ||
    input.control ||
    input.meta ||
    input.shift ||
    input.isComposing
  )
    return null
  return (
    SPLIT_FOCUS_BINDINGS.find(
      (binding) =>
        keys.includes(binding.spec) &&
        (input.code === binding.code ||
          (input.code === '' && input.key.toLowerCase() === binding.key.toLowerCase())),
    ) ?? null
  )
}

export function parseSplitFocusContext(value: unknown): SplitFocusContext | null {
  if (typeof value !== 'object' || value === null) return null
  const context = value as Partial<SplitFocusContext>
  if (
    typeof context.revision !== 'string' ||
    context.revision.length === 0 ||
    context.revision.length > 128 ||
    !Array.isArray(context.members) ||
    context.members.length < 2 ||
    !context.members.every((member) => typeof member === 'string') ||
    new Set(context.members).size !== context.members.length ||
    !Array.isArray(context.keys) ||
    context.keys.length === 0 ||
    !context.keys.every((key) => SPLIT_FOCUS_BINDINGS.some((binding) => binding.spec === key))
  )
    return null
  return { revision: context.revision, members: [...context.members], keys: [...context.keys] }
}
