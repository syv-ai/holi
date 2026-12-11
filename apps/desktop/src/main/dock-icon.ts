/** @public */
export const MAX_DOCK_ICON = 4_000_000

export function isDockIconPng(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_DOCK_ICON &&
    value.startsWith('data:image/png;base64,')
  )
}
