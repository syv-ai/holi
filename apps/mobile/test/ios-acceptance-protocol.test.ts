import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sandbox = vi.hoisted(() => ({ documents: '' }))
vi.mock('@nativescript/core', async () => ({
  knownFolders: { documents: () => ({ path: sandbox.documents }) },
  path: await import('node:path'),
}))
vi.mock('../app/native-posix.ios', async () => {
  const { readdirSync } = await import('node:fs')
  return { nativeIO: { names: (root: string) => readdirSync(root) } }
})

import { createIOSAcceptanceMailbox } from '../app/ios-acceptance-loop.ios'
import { runGitCompatibilityCheck } from '../app/compatibility-check.ios'
import { nativeGit } from '../app/native-git.ios'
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

  it.each([
    { parameters: ['not-a-record'] },
    { parameters: { interruptionMode: 1 } },
    { managedRequest: [] },
    { managedRequest: null },
  ])('refuses malformed command payloads before dispatch: %j', (command) => {
    expect(() =>
      validateAcceptanceRequest({ ...request, command: { phase: 'managed-git', ...command } }),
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

// A real-filesystem Foundation adapter: file attributes use lstat (including dangling
// links), NSData reads bytes synchronously, and atomic writes rename a sibling file.
// This models the mailbox contract, not native durability or Git execution.
describe('persistent app mailbox', () => {
  const pid = 81
  let loadedFiles: string[]
  beforeEach(() => {
    sandbox.documents = mkdtempSync(join(tmpdir(), 'holi-ios-mailbox-'))
    loadedFiles = []
    vi.stubGlobal('NSFileTypeDirectory', 'directory')
    vi.stubGlobal('NSFileTypeRegular', 'regular')
    vi.stubGlobal('NSUTF8StringEncoding', 4)
    vi.stubGlobal('interop', {
      Reference: class {
        value = undefined
      },
    })
    vi.stubGlobal('NSProcessInfo', { processInfo: { processIdentifier: pid } })
    vi.stubGlobal('NSFileManager', {
      defaultManager: {
        createDirectoryAtPathWithIntermediateDirectoriesAttributesError(root: string) {
          mkdirSync(root, { recursive: true })
          return true
        },
        attributesOfItemAtPathError(file: string) {
          try {
            const item = lstatSync(file)
            return {
              fileType: () =>
                item.isSymbolicLink()
                  ? 'symlink'
                  : item.isDirectory()
                    ? 'directory'
                    : item.isFile()
                      ? 'regular'
                      : 'other',
              fileSize: () => item.size,
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
          }
        },
        fileExistsAtPath: existsSync,
        removeItemAtPathError(file: string) {
          rmSync(file)
          return true
        },
      },
    })
    vi.stubGlobal('NSData', {
      dataWithContentsOfFile(file: string) {
        loadedFiles.push(file)
        return readFileSync(file)
      },
    })
    vi.stubGlobal('NSString', {
      stringWithString: (value: string) => ({
        dataUsingEncoding: () => ({
          length: Buffer.byteLength(value),
          writeToFileAtomically(file: string, atomic: boolean) {
            if (!atomic) throw new Error('Expected Foundation atomic write')
            writeFileSync(`${file}.tmp`, value)
            renameSync(`${file}.tmp`, file)
            return true
          },
        }),
      }),
      alloc: () => ({
        initWithDataEncoding(data: Uint8Array) {
          try {
            return new TextDecoder('utf-8', { fatal: true }).decode(data)
          } catch {
            return null
          }
        },
      }),
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    rmSync(sandbox.documents, { recursive: true, force: true })
  })
  const enqueue = (root: string, sequence: number, extra: Record<string, unknown> = {}) => {
    const value = { ...request, sequence, ...extra }
    writeFileSync(join(root, `request-${runId}-${sequence}.json`), JSON.stringify(value))
  }

  it('publishes the host readiness record and serves several requests without relaunching', async () => {
    const mailbox = createIOSAcceptanceMailbox(runId, 2)
    expect(
      validateAcceptanceReady(
        JSON.parse(readFileSync(join(mailbox.root, 'ready.json'), 'utf8')),
        runId,
        2,
      ),
    ).toMatchObject({ pid })
    const dispatch = async (value: typeof request) => ({
      status: 'passed',
      report: { caseId: value.caseId },
    })
    for (const sequence of [4, 5]) {
      enqueue(mailbox.root, sequence)
      const answer = await mailbox.poll(dispatch)
      expect(validateAcceptanceResponse(answer, { ...request, sequence })).toMatchObject({
        ok: true,
        result: { status: 'passed', report: { caseId: request.caseId } },
      })
      expect(existsSync(join(mailbox.root, `request-${runId}-${sequence}.json`))).toBe(false)
    }
    mailbox.close()
    expect(existsSync(join(mailbox.root, 'ready.json'))).toBe(false)
  })

  it('rejects replay and older sequences even after the host deletes responses', async () => {
    const mailbox = createIOSAcceptanceMailbox(runId, 2)
    const effects: number[] = []
    const dispatch = async (value: typeof request) => {
      effects.push(value.sequence)
    }
    enqueue(mailbox.root, 4)
    await mailbox.poll(dispatch)
    rmSync(join(mailbox.root, `response-${runId}-4.json`))
    for (const sequence of [4, 3]) {
      enqueue(mailbox.root, sequence)
      await expect(mailbox.poll(dispatch)).rejects.toThrow()
      rmSync(join(mailbox.root, `request-${runId}-${sequence}.json`))
    }
    enqueue(mailbox.root, 5)
    expect((await mailbox.poll(dispatch))?.ok).toBe(true)
    expect(effects).toEqual([4, 5])
  })

  it('claims a sequence while dispatch is pending, including failed dispatches', async () => {
    const mailbox = createIOSAcceptanceMailbox(runId, 2)
    let fail!: (reason: Error) => void
    const pending = new Promise<never>((_, reject) => {
      fail = reject
    })
    enqueue(mailbox.root, 4)
    const first = mailbox.poll(async () => pending)
    enqueue(mailbox.root, 4)
    expect(
      await mailbox.poll(async () => {
        throw new Error('must not dispatch')
      }),
    ).toBeUndefined()
    fail(new Error('fixture refusal'))
    expect((await first)?.ok).toBe(false)
    rmSync(join(mailbox.root, `response-${runId}-4.json`))
    await expect(mailbox.poll(async () => undefined)).rejects.toThrow()
  })

  it('passes the private credential only to its request and removes the secret file', async () => {
    const mailbox = createIOSAcceptanceMailbox(runId, 2)
    const credentialFile = join(mailbox.root, `credential-${runId}-4.secret`)
    writeFileSync(credentialFile, 'private fixture credential')
    enqueue(mailbox.root, 4, { credentialFile })
    let supplied: string | undefined
    await mailbox.poll(async (_, credential) => {
      supplied = credential
    })
    expect(supplied).toBe('private fixture credential')
    expect(existsSync(credentialFile)).toBe(false)
    enqueue(mailbox.root, 5)
    await mailbox.poll(async (_, credential) => {
      supplied = credential
    })
    expect(supplied).toBeUndefined()
    expect(readFileSync(join(mailbox.root, `response-${runId}-4.json`), 'utf8')).not.toContain(
      'private fixture credential',
    )
  })

  it.each(['symlink', 'directory', 'oversized'] as const)(
    'refuses a %s credential before loading its bytes or dispatching',
    async (kind) => {
      const mailbox = createIOSAcceptanceMailbox(runId, 2)
      const credentialFile = join(mailbox.root, `credential-${runId}-4.secret`)
      if (kind === 'symlink') {
        const outside = join(sandbox.documents, 'outside.secret')
        writeFileSync(outside, 'outside credential')
        symlinkSync(outside, credentialFile)
      } else if (kind === 'directory') mkdirSync(credentialFile)
      else writeFileSync(credentialFile, Buffer.alloc(16 * 1024 + 1))
      enqueue(mailbox.root, 4, { credentialFile })
      let dispatched = false
      const answer = await mailbox.poll(async () => {
        dispatched = true
      })
      expect(answer?.ok).toBe(false)
      expect(dispatched).toBe(false)
      expect(loadedFiles).not.toContain(credentialFile)
      expect(readdirSync(mailbox.root)).toContain(`credential-${runId}-4.secret`)
    },
  )

  it('refuses requests from a previous app generation without consuming them', async () => {
    const mailbox = createIOSAcceptanceMailbox(runId, 2)
    enqueue(mailbox.root, 4, { generation: 1 })
    await expect(mailbox.poll(async () => undefined)).rejects.toThrow()
    expect(existsSync(join(mailbox.root, `request-${runId}-4.json`))).toBe(true)
  })
})

it('uses explicit Git fixture settings without borrowing launch credentials', async () => {
  const environmentRead = vi.fn(() => 'launch credential must not be used')
  vi.stubGlobal('NSProcessInfo', {
    processInfo: { environment: { objectForKey: environmentRead } },
  })
  const configuration = {
    root: '/private-fixture',
    url: 'https://fixture.invalid/vault.git',
    invalidTls: 'https://invalid-tls.invalid/vault.git',
    user: 'fixture-user',
    password: 'private-secret',
  }
  // Stop at the first external transport operation; this does not model Git itself.
  const transport = vi.spyOn(nativeGit, 'run').mockRejectedValue(new Error('transport unavailable'))
  try {
    await expect(runGitCompatibilityCheck(runId, configuration)).rejects.toThrow(
      'transport unavailable',
    )
    expect(transport).toHaveBeenCalledWith(
      'clone',
      configuration.root,
      configuration.url,
      configuration.user,
      configuration.password,
    )
    transport.mockClear()
    await expect(
      runGitCompatibilityCheck(runId, { ...configuration, password: '' }),
    ).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
    expect(environmentRead).not.toHaveBeenCalled()
  } finally {
    transport.mockRestore()
    vi.unstubAllGlobals()
  }
})
