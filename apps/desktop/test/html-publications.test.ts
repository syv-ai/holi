import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createHtmlPublications } from '../src/main/vault/html-publications'

const context = {
  owner: 7,
  remote: 'holi/vault',
  root: '/vault',
  path: 'pages/one.html',
}

function setup() {
  const publications = createHtmlPublications(() => 'nonce')
  const publication = publications.acquire(context)
  return { publications, publication }
}

describe('HTML publications', () => {
  it('publishes the fingerprint only after the admitted frame finishes with exact bytes', () => {
    const { publications, publication } = setup()
    const bytes = Buffer.from('<h1>hello</h1>')

    expect(publication.url).toBe('holi-page://vault/pages%2Fone.html?publication=nonce')
    expect(publications.admit('nonce', 7, 11)).toBe(true)
    expect(publications.finish('nonce', 11, bytes)).toBe(true)
    expect(publications.status('nonce', context)).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    )
  })

  it('does not publish before finish or after a request failure', () => {
    const { publications } = setup()
    publications.admit('nonce', 7, 11)
    expect(publications.status('nonce', context)).toBeNull()
    publications.fail('nonce', 11)
    expect(publications.finish('nonce', 11, Buffer.from('A'))).toBe(false)
    expect(publications.status('nonce', context)).toBeNull()
  })

  it('rejects duplicate admission, replay, and a frame claimed by another window', () => {
    const { publications } = setup()
    expect(publications.admit('nonce', 8, 11)).toBe(false)
    expect(publications.admit('nonce', 7, 11)).toBe(true)
    expect(publications.admit('nonce', 7, 11)).toBe(false)
    expect(publications.admit('nonce', 7, 12)).toBe(false)
    publications.finish('nonce', 11, Buffer.from('A'))
    expect(publications.admit('nonce', 7, 11)).toBe(false)
  })

  it('invalidates evidence on subsequent navigation, error, destruction, or release', () => {
    for (const invalidate of [
      (registry: ReturnType<typeof createHtmlPublications>) => registry.navigate('nonce', 11),
      (registry: ReturnType<typeof createHtmlPublications>) => registry.fail('nonce', 11),
      (registry: ReturnType<typeof createHtmlPublications>) => registry.destroy('nonce', 11),
      (registry: ReturnType<typeof createHtmlPublications>) => registry.release('nonce'),
    ]) {
      const { publications } = setup()
      publications.admit('nonce', 7, 11)
      publications.finish('nonce', 11, Buffer.from('A'))
      invalidate(publications)
      expect(publications.status('nonce', context)).toBeNull()
      expect(publications.admit('nonce', 7, 11)).toBe(false)
    }
  })

  it('scopes ready status to its owner and current vault context', () => {
    const { publications } = setup()
    publications.admit('nonce', 7, 11)
    publications.finish('nonce', 11, Buffer.from('A'))
    expect(publications.status('nonce', { ...context, owner: 8 })).toBeNull()
    expect(publications.status('nonce', { ...context, root: '/other' })).toBeNull()
    expect(publications.status('nonce', { ...context, remote: 'other/vault' })).toBeNull()
    expect(publications.status('nonce', { ...context, path: 'pages/two.html' })).toBeNull()
  })

  it('distinguishes the served bytes from a different version of the same page', () => {
    const { publications } = setup()
    publications.admit('nonce', 7, 11)
    publications.finish('nonce', 11, Buffer.from('A'))
    expect(publications.status('nonce', context)).toBe(
      '559aead08264d5795d3909718cdd05abd49572e84fe55590eef31a88a08fdffd',
    )
    expect(publications.status('nonce', context)).not.toBe(
      createHash('sha256').update('B').digest('hex'),
    )
  })
})
