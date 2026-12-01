import { knownFolders, path } from '@nativescript/core'
import {
  validateAcceptanceRequest,
  type IOSAcceptanceRequest,
  type IOSAcceptanceResponse,
} from './ios-acceptance-protocol'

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
  if (!attributes || attributes.fileType() === NSFileTypeSymbolicLink)
    throw new Error('Acceptance mailbox is not a private directory')
  const owned = (name: string) => {
    if (!/^(request|response|ready)-[a-f0-9-]{36}(?:-[0-9]{1,8})?\.json$/.test(name))
      throw new Error('Invalid acceptance mailbox filename')
    const target = path.join(root, name)
    const item = manager.attributesOfItemAtPathError(target, undefined)
    if (item?.fileType() === NSFileTypeSymbolicLink) throw new Error('Mailbox symlink rejected')
    return target
  }
  const read = (file: string): string | undefined => {
    if (!manager.fileExistsAtPath(file)) return undefined
    const data = NSData.dataWithContentsOfFile(file)
    if (!data || Number(data.length) > MAX_MESSAGE_BYTES)
      throw new Error('Invalid mailbox message size')
    return NSString.alloc().initWithDataEncoding(data, NSUTF8StringEncoding).toString()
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
  const readyFile = owned(`ready-${runId}-${generation}.json`)
  atomicWrite(readyFile, JSON.stringify({ version: 1, runId, generation, pid }))
  let busy = false
  let closed = false
  return {
    root,
    async poll(
      dispatch: (request: IOSAcceptanceRequest, credential?: string) => Promise<unknown>,
    ): Promise<IOSAcceptanceResponse | undefined> {
      if (busy || closed) return undefined
      const names = manager.contentsOfDirectoryAtPathError(root, undefined) as string[] | null
      const candidate = names?.find(
        (name) => name.startsWith(`request-${runId}-`) && name.endsWith('.json'),
      )
      if (!candidate) return undefined
      const requestFile = owned(candidate)
      const source = read(requestFile)
      if (!source) return undefined
      const request = validateAcceptanceRequest(JSON.parse(source))
      if (
        request.runId !== runId ||
        request.generation !== generation ||
        request.expectedPid !== pid
      )
        throw new Error('Stale or misdirected acceptance request')
      const responseFile = owned(`response-${runId}-${request.sequence}.json`)
      if (manager.fileExistsAtPath(responseFile)) throw new Error('Duplicate acceptance sequence')
      remove(requestFile)
      busy = true
      let credential: string | undefined
      try {
        if (request.credentialFile !== undefined) {
          const expected = path.join(root, `credential-${runId}-${request.sequence}.secret`)
          if (request.credentialFile !== expected)
            throw new Error('Credential path escaped acceptance mailbox')
          const data = NSData.dataWithContentsOfFile(expected)
          if (!data || Number(data.length) > 16 * 1024)
            throw new Error('Invalid fixture credential')
          credential = NSString.alloc().initWithDataEncoding(data, NSUTF8StringEncoding).toString()
          remove(expected)
        }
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
