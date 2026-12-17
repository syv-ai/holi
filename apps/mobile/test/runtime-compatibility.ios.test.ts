import { afterEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ report: '' }))
vi.mock('@nativescript/core', () => ({
  Device: { osVersion: 'test-os' },
  File: {
    fromPath: () => ({
      writeTextSync: (text: string, onError: (error: Error | null) => void) => {
        state.report = text
        onError(null)
      },
    }),
  },
  knownFolders: {
    documents: () => ({ path: '/test/documents' }),
    ios: { library: () => ({ path: '/test/library' }) },
  },
  path: { join: (...parts: string[]) => parts.join('/') },
}))
vi.mock('../app/note-metadata', () => ({
  createNoteMetadata: () => {
    throw new Error('controlled storage failure')
  },
}))
vi.mock('../app/note-metadata-settings.ios', () => ({ noteMetadataSettings: {} }))
vi.mock('@holi/shared/vault-format', () => ({
  runVaultFormatCorpus: () => ({ passed: 1, total: 1, failed: 0 }),
}))
vi.mock('../app/native-files.ios', () => ({ createNativeFiles: () => ({}), nativeFiles: {} }))
vi.mock('../app/vault-storage-check', () => ({ runVaultStorageCheck: vi.fn() }))
vi.mock('../app/native-posix.ios', () => ({ nativeIO: {} }))
vi.mock('../app/vault-storage', () => ({ createVaultStorage: vi.fn() }))
vi.mock('../app/storage-staging', () => ({ stagingDirectory: vi.fn() }))
vi.mock('../app/storage-restart.ios', () => ({ runRestartPhase: vi.fn() }))
vi.mock('../app/move-restart.ios', () => ({ runMoveRestart: vi.fn() }))
vi.mock('../app/compatibility-check.ios', () => ({ runGitCompatibilityCheck: vi.fn() }))
vi.mock('../app/working-copy-check.ios', () => ({ runWorkingCopyCheck: vi.fn() }))
vi.mock('../app/managed-git-check.ios', () => ({
  runManagedGitCheck: () => {
    throw new Error('outside fixture')
  },
}))
import { checkCompatibility } from '../app/runtime.ios'

const runId = '79700000-0000-4000-8000-000000000001'
function setup(phase = 'normal', mainThread = true) {
  vi.stubGlobal('NSProcessInfo', {
    processInfo: {
      environment: {
        objectForKey: (key: string) =>
          key === 'HOLI_STORAGE_PHASE' ? phase : key === 'HOLI_COMPAT_RUN_ID' ? runId : null,
      },
    },
  })
  let inCallback = false
  vi.stubGlobal('NSThread', {
    get isMainThread() {
      expect(inCallback).toBe(true)
      return mainThread
    },
  })
  const prompts: string[] = []
  let generations = 0
  vi.stubGlobal('HoliFoundationModels', {
    availabilityReason: () => 'available',
    createTextSession() {
      return {
        startTextPromptCallback: HoliFoundationModels.startTextPromptCallback,
        dispose() {},
      }
    },
    startTextPromptCallback(prompt: string, callback: (json: string) => void) {
      const requestId = `native-${prompts.length}`
      prompts.push(prompt)
      let cancelled = false
      queueMicrotask(() => {
        if (prompt.trim() && !cancelled) generations++
        inCallback = true
        try {
          callback(
            JSON.stringify(
              cancelled
                ? { requestId, kind: 'cancelled' }
                : { requestId, kind: 'error', code: 'blank-prompt' },
            ),
          )
        } finally {
          inCallback = false
        }
      })
      return {
        requestId,
        cancel() {
          cancelled = true
        },
      }
    },
  })
  return { prompts, generations: () => generations }
}
afterEach(() => {
  vi.unstubAllGlobals()
  state.report = ''
})

it('retains correlated inference-free native callbacks and JS thread observations after later failure', async () => {
  const native = setup()
  await checkCompatibility()
  const report = JSON.parse(state.report)
  expect(report.foundationModels).toBe('available')
  expect(report.foundationModelsDiagnostic).toEqual({
    runId,
    blank: {
      requestId: 'native-0',
      event: { requestId: 'native-0', kind: 'error', code: 'blank-prompt' },
      mainThread: true,
    },
    cancelled: {
      requestId: 'native-1',
      event: { requestId: 'native-1', kind: 'cancelled' },
      mainThread: true,
    },
  })
  expect(native.prompts).toHaveLength(2)
  expect(native.prompts[0].trim()).toBe('')
  expect(native.generations()).toBe(0)
  expect(report.failure.phase).toBe('note-metadata')
})

it('does not probe availability or start prompt requests in recovery phases', async () => {
  for (const phase of ['stage', 'recovery', 'move-stage', 'move-recovery', 'working-copy']) {
    const native = setup(phase)
    vi.stubGlobal('HoliFoundationModels', {
      startTextPromptCallback: () => {
        throw new Error('must not probe')
      },
      availabilityReason: () => {
        throw new Error('must not probe')
      },
    })
    await checkCompatibility()
    expect(JSON.parse(state.report).failure.phase).toBe('note-metadata')
    expect(native.prompts).toHaveLength(0)
  }
})

it('records missing, malformed and off-main integration as compatibility failures', async () => {
  for (const integration of [
    undefined,
    { availabilityReason: () => 'bad' },
    { availabilityReason: () => 'available' },
    {
      availabilityReason: () => 'available',
      createTextSession: () => ({
        startTextPromptCallback: (_prompt: string, callback: (value: string) => void) => {
          queueMicrotask(() => callback('invalid'))
          return { requestId: 'bad', cancel() {} }
        },
        dispose() {},
      }),
    },
  ]) {
    setup()
    vi.stubGlobal('NSThread', { isMainThread: true })
    vi.stubGlobal('HoliFoundationModels', integration)
    await checkCompatibility()
    const report = JSON.parse(state.report)
    expect(report.error).toBeTruthy()
    expect(report.failure.phase).toMatch(/^foundation-models/)
  }
  setup('normal', false)
  await checkCompatibility()
  const report = JSON.parse(state.report)
  expect(report.error).toBeTruthy()
  expect(report.foundationModelsDiagnostic.blank.mainThread).toBe(false)
})
