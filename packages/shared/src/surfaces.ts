const SURFACE_NAME = /^[a-z][a-z0-9-]*$/

export function isSurfaceName(value: string): boolean {
  return SURFACE_NAME.test(value)
}
