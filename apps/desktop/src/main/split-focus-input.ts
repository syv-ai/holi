import {
  matchNativeSplitFocus,
  type NativeSplitFocus,
  type SplitFocusContext,
  type SplitFocusInput,
} from '@holi/shared'

export function createSplitFocusInput(deps: {
  context(): SplitFocusContext | null
  source(): string | null
  deliver(event: NativeSplitFocus, valid: () => boolean): void
}): (input: SplitFocusInput) => boolean {
  return (input) => {
    const context = deps.context()
    const source = deps.source()
    if (
      !context ||
      source === null ||
      !context.members.includes(source) ||
      !matchNativeSplitFocus(input, context.keys)
    )
      return false
    const valid = (): boolean =>
      deps.context() === context &&
      deps.context()?.revision === context.revision &&
      deps.source() === source
    deps.deliver(
      {
        revision: context.revision,
        source,
        input: {
          key: input.key,
          code: input.code,
          altKey: input.alt,
          ctrlKey: input.control,
          metaKey: input.meta,
          shiftKey: input.shift,
          isComposing: input.isComposing === true,
          repeat: input.isAutoRepeat === true,
        },
      },
      valid,
    )
    return true
  }
}
