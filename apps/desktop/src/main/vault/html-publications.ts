import { createHash, randomBytes } from 'node:crypto'

export type HtmlPublicationContext = {
  owner: number
  remote: string
  root: string
  path: string
}

type Publication = HtmlPublicationContext & {
  nonce: string
  frameId: number | null
  fingerprint: string | null
  retired: boolean
}

export function createHtmlPublications(
  makeNonce: () => string = () => randomBytes(24).toString('base64url'),
) {
  const publications = new Map<string, Publication>()
  const frames = new Map<number, string>()

  function retire(publication: Publication): void {
    publication.retired = true
    publication.fingerprint = null
    if (publication.frameId !== null && frames.get(publication.frameId) === publication.nonce)
      frames.delete(publication.frameId)
  }

  function urlFor(context: HtmlPublicationContext, nonce: string): string {
    const path = context.path.split('/').map(encodeURIComponent).join('/')
    return `holi-page://vault/${path}?publication=${encodeURIComponent(nonce)}`
  }

  return {
    acquire(context: HtmlPublicationContext): { nonce: string; url: string } {
      const nonce = makeNonce()
      const publication: Publication = {
        ...context,
        nonce,
        frameId: null,
        fingerprint: null,
        retired: false,
      }
      publications.set(nonce, publication)
      return {
        nonce,
        url: urlFor(context, nonce),
      }
    },
    admit(nonce: string, owner: number, frameId: number): boolean {
      const publication = publications.get(nonce)
      if (
        !publication ||
        publication.owner !== owner ||
        publication.retired ||
        publication.frameId !== null ||
        frames.has(frameId)
      )
        return false
      publication.frameId = frameId
      frames.set(frameId, nonce)
      return true
    },
    finish(nonce: string, frameId: number, bytes: Uint8Array): boolean {
      const publication = publications.get(nonce)
      if (
        !publication ||
        publication.retired ||
        publication.fingerprint !== null ||
        publication.frameId !== frameId ||
        frames.get(frameId) !== nonce
      )
        return false
      publication.fingerprint = createHash('sha256').update(bytes).digest('hex')
      return true
    },
    navigate(nonce: string, frameId: number): void {
      const publication = publications.get(nonce)
      if (publication?.frameId === frameId) retire(publication)
    },
    fail(nonce: string, frameId: number): void {
      const publication = publications.get(nonce)
      if (publication?.frameId === frameId) retire(publication)
    },
    destroy(nonce: string, frameId: number): void {
      const publication = publications.get(nonce)
      if (publication?.frameId === frameId) retire(publication)
    },
    status(nonce: string, current: HtmlPublicationContext): string | null {
      const publication = publications.get(nonce)
      if (
        !publication ||
        publication.retired ||
        publication.fingerprint === null ||
        publication.owner !== current.owner ||
        publication.remote !== current.remote ||
        publication.root !== current.root ||
        publication.path !== current.path
      )
        return null
      return publication.fingerprint
    },
    release(nonce: string): void {
      const publication = publications.get(nonce)
      if (publication) {
        retire(publication)
        publications.delete(nonce)
      }
    },
  }
}
