export const IOS_ACCEPTANCE_PROTOCOL_VERSION = 1

export interface IOSAcceptanceRequest {
  version: 1
  runId: string
  sequence: number
  caseId: string
  expectedPid: number
  command: string
  credentialFile?: string
}

export interface IOSAcceptanceResponse {
  version: 1
  runId: string
  sequence: number
  caseId: string
  pid: number
  ok: boolean
  result?: unknown
  error?: string
}

export function validateAcceptanceResponse(
  value: unknown,
  expected: Pick<IOSAcceptanceRequest, 'runId' | 'sequence' | 'caseId' | 'expectedPid'>,
): IOSAcceptanceResponse {
  if (!value || typeof value !== 'object') throw new Error('Invalid iOS acceptance response')
  const response = value as Partial<IOSAcceptanceResponse>
  if (
    response.version !== IOS_ACCEPTANCE_PROTOCOL_VERSION ||
    response.runId !== expected.runId ||
    response.sequence !== expected.sequence ||
    response.caseId !== expected.caseId ||
    response.pid !== expected.expectedPid ||
    typeof response.ok !== 'boolean'
  )
    throw new Error('Mismatched iOS acceptance response identity')
  return response as IOSAcceptanceResponse
}
