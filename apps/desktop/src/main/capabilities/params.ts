import { CapabilityError } from './error'

export function paramsObject(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CapabilityError('BAD_REQUEST', 'params must be an object')
  }
  return raw as Record<string, unknown>
}

export function stringParam(raw: Record<string, unknown>, key: string): string {
  const value = raw[key]
  if (typeof value !== 'string' || value === '') {
    throw new CapabilityError('BAD_REQUEST', `${key} is required`)
  }
  return value
}

export function limitParam(
  raw: Record<string, unknown>,
  key: string,
  fallback: number,
  max: number,
): number {
  const value = raw[key]
  if (value === undefined || value === '') return fallback
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    throw new CapabilityError('BAD_REQUEST', `${key} must be a positive integer`)
  }
  return Math.min(n, max)
}

export const noParams = (): Record<string, never> => ({})

export const pathParams = (raw: unknown): { path: string } => ({
  path: stringParam(paramsObject(raw), 'path'),
})

export function flagParam(raw: Record<string, unknown>, key: string): boolean {
  const value = raw[key]
  if (value === undefined || value === false) return false
  if (value === true || value === 'true') return true
  throw new CapabilityError('BAD_REQUEST', `${key} is a flag`)
}

export function optionalStringParam(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new CapabilityError('BAD_REQUEST', `${key} must be a string`)
  return value
}
