import { knownFolders, path } from '@nativescript/core'
import {
  validateAcceptanceRequest,
  validateAcceptanceReady,
  type IOSAcceptanceRequest,
  type IOSAcceptanceResponse,
} from './ios-acceptance-protocol'
import { nativeIO } from './native-posix.ios'

const MAX_MESSAGE_BYTES = 256 * 1024
const delay = () => new Promise<void>((resolve) => setTimeout(resolve, 25))

/** Owns and services the app-private mailbox for a persistent Simulator process. */
export function createIOSAcceptanceMailbox(runId: string, generation: number) {
  const documents = knownFolders.documents().path
  const root = path.join(documents, 'ios-acceptance')
  const manager = NSFileManager.defaultManager
  const error = new interop.Reference<NSError>()
  if (
    !manager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(
      root,
      true,
      null,
      error,
    )
  )
    throw new Error(error.value?.localizedDescription ?? 'Could not create acceptance mailbox')
  const attributes = manager.attributesOfItemAtPathError(root, undefined)
  if (!attributes || attributes.fileType() !== NSFileTypeDirectory)
    throw new Error('Acceptance mailbox is not a private directory')
  const owned = (name: string) => {
    if (
      name !== 'ready.json' &&
      !/^(?:request|response)-[a-f0-9-]{36}-[0-9]{1,8}\.json$/i.test(name) &&
      !/^credential-[a-f0-9-]{36}-[0-9]{1,8}\.secret$/i.test(name)
    )
      throw new Error('Invalid acceptance mailbox filename')
    const target = path.join(root, name)
    const item = manager.attributesOfItemAtPathError(target, undefined)
    if (item && item.fileType() !== NSFileTypeRegular)
      throw new Error('Mailbox file is not a regular file')
    return target
  }
  const read = (file: string, maximumBytes = MAX_MESSAGE_BYTES): string | undefined => {
    const item = manager.attributesOfItemAtPathError(file, undefined)
    if (!item) return undefined
    if (item.fileType() !== NSFileTypeRegular || Number(item.fileSize()) > maximumBytes)
      throw new Error('Invalid mailbox file type or size')
    const data = NSData.dataWithContentsOfFile(file)
    if (!data || Number(data.length) > maximumBytes) throw new Error('Invalid mailbox message size')
    const text = NSString.alloc().initWithDataEncoding(data, NSUTF8StringEncoding)
    if (!text) throw new Error('Invalid mailbox UTF-8')
    return text.toString()
  }
  const remove = (file: string) => {
    if (manager.fileExistsAtPath(file) && !manager.removeItemAtPathError(file, undefined))
      throw new Error('Could not remove claimed mailbox file')
  }
  const atomicWrite = (file: string, value: string) => {
    const data = NSString.stringWithString(value).dataUsingEncoding(NSUTF8StringEncoding)
    if (!data || Number(data.length) > MAX_MESSAGE_BYTES || !data.writeToFileAtomically(file, true))
      throw new Error('Could not write acceptance message')
  }
  const pid = NSProcessInfo.processInfo.processIdentifier
  const ready = validateAcceptanceReady({ version: 1, runId, generation, pid }, runId, generation)
  const readyFile = owned('ready.json')
  atomicWrite(readyFile, JSON.stringify(ready))
  let lastSequence = 0
  let busy = false
  let closed = false
  return {
    root,
    async poll(
      dispatch: (request: IOSAcceptanceRequest, credential?: string) => Promise<unknown>,
    ): Promise<IOSAcceptanceResponse | undefined> {
      if (busy || closed) return undefined
      const candidate = nativeIO
        .names(root)
        .find((name) => name.startsWith(`request-${runId}-`) && name.endsWith('.json'))
      if (!candidate) return undefined
      const requestFile = owned(candidate)
      const source = read(requestFile)
      if (!source) return undefined
      const request = validateAcceptanceRequest(JSON.parse(source))
      if (
        request.runId !== runId ||
        request.generation !== generation ||
        request.expectedPid !== pid ||
        candidate !== `request-${runId}-${request.sequence}.json`
      )
        throw new Error('Stale or misdirected acceptance request')
      const responseFile = owned(`response-${runId}-${request.sequence}.json`)
      if (request.sequence <= lastSequence || manager.fileExistsAtPath(responseFile))
        throw new Error('Duplicate or out-of-order acceptance sequence')
      lastSequence = request.sequence
      remove(requestFile)
      busy = true
      try {
        const answer: IOSAcceptanceResponse = {
          version: 1,
          runId,
          generation,
          sequence: request.sequence,
          caseId: request.caseId,
          pid,
          ok: false,
        }
        try {
          let credential: string | undefined
          if (request.credentialFile !== undefined) {
            const expected = owned(`credential-${runId}-${request.sequence}.secret`)
            if (request.credentialFile !== expected)
              throw new Error('Credential path escaped acceptance mailbox')
            credential = read(expected, 16 * 1024)
            if (!credential) throw new Error('Invalid fixture credential')
            remove(expected)
          }
          answer.result = await dispatch(request, credential)
          answer.ok = true
        } catch (failure) {
          answer.error = String(failure)
        }
        atomicWrite(responseFile, JSON.stringify(answer))
        return answer
      } finally {
        busy = false
      }
    },
    async run(dispatch: (request: IOSAcceptanceRequest, credential?: string) => Promise<unknown>) {
      while (!closed) {
        await this.poll(dispatch)
        if (!closed) await delay()
      }
    },
    close() {
      closed = true
      remove(readyFile)
    },
  }
}
