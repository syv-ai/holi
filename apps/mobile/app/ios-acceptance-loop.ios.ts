import { File, knownFolders, path } from '@nativescript/core'
import type { IOSAcceptanceRequest, IOSAcceptanceResponse } from './ios-acceptance-protocol'

const MAX_MESSAGE_BYTES = 256 * 1024

/** Owns the app-private mailbox used by the persistent Simulator acceptance process. */
export function createIOSAcceptanceMailbox() {
  const root = path.join(knownFolders.documents().path, 'ios-acceptance')
  const manager = NSFileManager.defaultManager
  const error = new interop.Reference<NSError>()
  if (!manager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(root, true, null, error))
    throw new Error(error.value?.localizedDescription ?? 'Could not create acceptance mailbox')
  const owned = (name: string) => {
    if (!/^(request|response)-[a-f0-9-]{36}-[0-9]{1,8}\.json$/.test(name))
      throw new Error('Invalid acceptance mailbox filename')
    const target = path.join(root, name)
    const attributes = manager.attributesOfItemAtPathError(target, null)
    if (attributes?.fileType === NSFileTypeSymbolicLink) throw new Error('Mailbox symlink rejected')
    return target
  }
  const read = (file: string): string | undefined => {
    if (!manager.fileExistsAtPath(file)) return undefined
    const data = NSData.dataWithContentsOfFile(file)
    if (!data || Number(data.length) > MAX_MESSAGE_BYTES) throw new Error('Invalid mailbox message size')
    return NSString.alloc().initWithDataEncoding(data, NSUTF8StringEncoding).toString()
  }
  const remove = (file: string) => {
    if (manager.fileExistsAtPath(file)) manager.removeItemAtPathError(file, null)
  }
  const atomicWrite = (file: string, value: string) => {
    if (new TextEncoder().encode(value).length > MAX_MESSAGE_BYTES)
      throw new Error('Acceptance message exceeds size limit')
    const data = NSData.dataWithBytesLength(new TextEncoder().encode(value), new TextEncoder().encode(value).length)
    if (!data.writeToFileAtomically(file, true)) throw new Error('Could not write acceptance message')
  }
  return {
    root,
    async poll(
      request: IOSAcceptanceRequest,
      dispatch: (request: IOSAcceptanceRequest, credential?: string) => Promise<unknown>,
    ): Promise<IOSAcceptanceResponse | undefined> {
      const requestFile = owned(`request-${request.runId}-${request.sequence}.json`)
      const responseFile = owned(`response-${request.runId}-${request.sequence}.json`)
      const source = read(requestFile)
      if (source) {
        remove(requestFile)
        const parsed = JSON.parse(source) as IOSAcceptanceRequest
        if (JSON.stringify(parsed) !== JSON.stringify(request)) throw new Error('Acceptance request mismatch')
        let credential: string | undefined
        if (parsed.credentialFile !== undefined) {
          const credentialPath = parsed.credentialFile
          if (!credentialPath.startsWith(`${root}/credential-${parsed.runId}-${parsed.sequence}.secret`))
            throw new Error('Credential path escaped acceptance mailbox')
          const data = NSData.dataWithContentsOfFile(credentialPath)
          if (!data || Number(data.length) > 16 * 1024) throw new Error('Invalid fixture credential')
          credential = NSString.alloc().initWithDataEncoding(data, NSUTF8StringEncoding).toString()
          remove(credentialPath)
        }
        const answer: IOSAcceptanceResponse = {
          version: 1,
          runId: request.runId,
          sequence: request.sequence,
          caseId: request.caseId,
          pid: NSProcessInfo.processInfo.processIdentifier,
          ok: false,
        }
        try {
          answer.result = await dispatch(parsed, credential)
        } catch (failure) {
          answer.error = String(failure)
        }
        answer.ok = answer.error === undefined
        atomicWrite(responseFile, JSON.stringify(answer))
      }
      const response = read(responseFile)
      if (!response) return undefined
      remove(responseFile)
      return JSON.parse(response) as IOSAcceptanceResponse
    },
  }
}
