import { createHash, randomBytes } from 'node:crypto'

function base64url(buf: Buffer): string {
  return buf.toString('base64url')
}

export type RandomBytes = (size: number) => Buffer

export function createVerifier(random: RandomBytes = randomBytes): string {
  return base64url(random(32))
}

export function challengeFor(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest())
}

export function randomState(random: RandomBytes = randomBytes): string {
  return base64url(random(16))
}
