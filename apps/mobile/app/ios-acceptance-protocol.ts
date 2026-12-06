const IOS_ACCEPTANCE_PROTOCOL_VERSION = 1 as const

type IOSAcceptancePhase =
  | 'working-copy-commit'
  | 'normal'
  | 'working-copy'
  | 'stage'
  | 'recovery'
  | 'move-stage'
  | 'move-recovery'
  | 'managed-git'

export interface IOSAcceptanceCommand {
  phase: IOSAcceptancePhase
  parameters?: Record<string, string>
  managedRequest?: Record<string, unknown>
}

export interface IOSAcceptanceRequest {
  version: 1
  runId: string
  generation: number
  sequence: number
  caseId: string
  expectedPid: number
  command: IOSAcceptanceCommand
  credentialFile?: string
}

export interface IOSAcceptanceResponse {
  version: 1
  runId: string
  generation: number
  sequence: number
  caseId: string
  pid: number
  ok: boolean
  result?: unknown
  error?: string
}

export interface IOSAcceptanceReady {
  version: 1
  runId: string
  generation: number
  pid: number
}

const runIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const phases: IOSAcceptancePhase[] = [
  'normal',
  'working-copy',
  'working-copy-commit',
  'stage',
  'recovery',
  'move-stage',
  'move-recovery',
  'managed-git',
]

export function validateAcceptanceRequest(value: unknown): IOSAcceptanceRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid iOS acceptance request')
  const request = value as Partial<IOSAcceptanceRequest>
  if (
    request.version !== IOS_ACCEPTANCE_PROTOCOL_VERSION ||
    typeof request.runId !== 'string' ||
    !runIdPattern.test(request.runId) ||
    !Number.isSafeInteger(request.generation) ||
    request.generation! < 1 ||
    !Number.isSafeInteger(request.sequence) ||
    request.sequence! < 1 ||
    typeof request.caseId !== 'string' ||
    !/^[a-z0-9-]{1,80}$/.test(request.caseId) ||
    !Number.isSafeInteger(request.expectedPid) ||
    request.expectedPid! < 1 ||
    !request.command ||
    typeof request.command !== 'object' ||
    Array.isArray(request.command) ||
    !phases.includes(request.command.phase)
  )
    throw new Error('Invalid iOS acceptance request identity')
  const { parameters, managedRequest } = request.command
  if (
    parameters !== undefined &&
    (!parameters ||
      typeof parameters !== 'object' ||
      Array.isArray(parameters) ||
      Object.values(parameters).some((value) => typeof value !== 'string'))
  )
    throw new Error('Invalid iOS acceptance command parameters')
  if (
    managedRequest !== undefined &&
    (!managedRequest || typeof managedRequest !== 'object' || Array.isArray(managedRequest))
  )
    throw new Error('Invalid managed Git request')
  if (request.credentialFile !== undefined && typeof request.credentialFile !== 'string')
    throw new Error('Invalid iOS acceptance credential path')
  return request as IOSAcceptanceRequest
}

export function validateAcceptanceResponse(
  value: unknown,
  expected: Pick<
    IOSAcceptanceRequest,
    'runId' | 'generation' | 'sequence' | 'caseId' | 'expectedPid'
  >,
): IOSAcceptanceResponse {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid iOS acceptance response')
  const response = value as Partial<IOSAcceptanceResponse>
  if (
    response.version !== IOS_ACCEPTANCE_PROTOCOL_VERSION ||
    response.runId !== expected.runId ||
    response.generation !== expected.generation ||
    response.sequence !== expected.sequence ||
    response.caseId !== expected.caseId ||
    response.pid !== expected.expectedPid ||
    typeof response.ok !== 'boolean'
  )
    throw new Error('Mismatched iOS acceptance response identity')
  return response as IOSAcceptanceResponse
}

export function validateAcceptanceReady(
  value: unknown,
  runId: string,
  generation: number,
): IOSAcceptanceReady {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid iOS acceptance readiness')
  const ready = value as Partial<IOSAcceptanceReady>
  if (
    !runIdPattern.test(runId) ||
    !Number.isSafeInteger(generation) ||
    generation < 1 ||
    ready.version !== 1 ||
    ready.runId !== runId ||
    ready.generation !== generation ||
    !Number.isSafeInteger(ready.pid) ||
    ready.pid! < 1
  )
    throw new Error('Mismatched iOS acceptance readiness')
  return ready as IOSAcceptanceReady
}
