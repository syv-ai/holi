import { describe, expect, it } from 'vitest'
import {
  validateAcceptanceReady,
  validateAcceptanceRequest,
  validateAcceptanceResponse,
} from '../app/ios-acceptance-protocol'

const runId = '12345678-1234-1234-1234-123456789abc'
const request = {
  version: 1 as const,
  runId,
  generation: 2,
  sequence: 4,
  caseId: 'native-stage-interruption',
  expectedPid: 81,
  command: { phase: 'stage' as const, parameters: { fixture: 'primary' } },
}

describe('iOS acceptance protocol', () => {
  it('accepts a correlated command and response but rejects stale identities', () => {
    expect(validateAcceptanceRequest(request)).toEqual(request)
    expect(
      validateAcceptanceResponse(
        {
          version: 1,
          runId,
          generation: 2,
          sequence: 4,
          caseId: request.caseId,
          pid: 81,
          ok: true,
          result: { status: 'passed' },
        },
        request,
      ).ok,
    ).toBe(true)
    expect(() => validateAcceptanceRequest({ ...request, generation: 0 })).toThrow()
    expect(() =>
      validateAcceptanceResponse(
        {
          version: 1,
          runId,
          generation: 1,
          sequence: 4,
          caseId: request.caseId,
          pid: 81,
          ok: true,
        },
        request,
      ),
    ).toThrow()
  })

  it('accepts readiness only for the active run generation', () => {
    expect(
      validateAcceptanceReady({ version: 1, runId, generation: 2, pid: 81 }, runId, 2).pid,
    ).toBe(81)
    expect(() =>
      validateAcceptanceReady({ version: 1, runId, generation: 1, pid: 81 }, runId, 2),
    ).toThrow()
  })
})
