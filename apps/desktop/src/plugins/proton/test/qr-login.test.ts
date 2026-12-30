import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createQrLogin } from '../main/qr-login'

const originalPath = process.env.PATH
const directories: string[] = []

afterEach(async () => {
  process.env.PATH = originalPath
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  )
})

async function installCli(mode: 'success' | 'failure' | 'wait'): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'holi-proton-qr-'))
  directories.push(directory)
  const binary = join(directory, 'proton-cli')
  await writeFile(
    binary,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'proton version 5.11.0'; exit 0; fi
if [ "$6" = "login" ]; then
  row='▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄▀▄'
  i=0
  while [ "$i" -lt 11 ]; do printf '%s\\n' "$row" >&2; i=$((i + 1)); done
  ${mode === 'success' ? 'exit 0' : mode === 'failure' ? 'exit 1' : 'while :; do sleep 0.1; done'}
fi
profile="$6"
printf '{"profile":"%s","session":"valid","unlocked":true,"id":"verified-%s","email":"user@example.test"}' "$profile" "$profile"
`,
  )
  await chmod(binary, 0o700)
  process.env.PATH = `${directory}${delimiter}${originalPath ?? ''}`
}

describe('Proton QR approval', () => {
  it('verifies the isolated profile after approval without exposing CLI output', async () => {
    await installCli('success')
    const controller = new AbortController()
    const login = createQrLogin(controller.signal)
    const started = await login.begin('attempt')
    expect(started.qr).toContain('<svg')
    const account = await login.finish(started.attempt, async (verified) => verified)
    expect(account).toMatchObject({ profile: expect.stringMatching(/^holi-/), session: 'valid' })
  })

  it('treats a failed approval as a safe retryable error', async () => {
    await installCli('failure')
    const controller = new AbortController()
    const login = createQrLogin(controller.signal)
    const started = await login.begin('attempt')
    await expect(login.finish(started.attempt, async (verified) => verified)).rejects.toThrow(
      'did not complete',
    )
  })

  it('aborts approval on disable after the code is already visible', async () => {
    await installCli('wait')
    const controller = new AbortController()
    const login = createQrLogin(controller.signal)
    const started = await login.begin('attempt')
    const completion = login.finish(started.attempt, async (verified, signal) => {
      signal.throwIfAborted()
      return verified
    })
    controller.abort()
    await expect(completion).rejects.toThrow('cancelled')
    await expect(login.begin('next attempt')).rejects.toThrow('cancelled')
  })

  it('keeps cancellation active until the verified account is committed', async () => {
    await installCli('success')
    const controller = new AbortController()
    const login = createQrLogin(controller.signal)
    const started = await login.begin('attempt')
    let received: AbortSignal | undefined
    let entered!: () => void
    const reachedCommit = new Promise<void>((resolve) => {
      entered = resolve
    })
    const completion = login.finish(started.attempt, async (_verified, signal) => {
      received = signal
      entered()
      await new Promise((resolve) => setTimeout(resolve, 10))
      signal.throwIfAborted()
      return 'committed'
    })
    await reachedCommit
    controller.abort()
    await expect(completion).rejects.toThrow('cancelled')
    expect(received?.aborted).toBe(true)
  })

  it('cancels the pending child and rejects a later verification', async () => {
    await installCli('wait')
    const controller = new AbortController()
    const login = createQrLogin(controller.signal)
    const started = await login.begin('attempt')
    login.cancel(started.attempt)
    await expect(login.finish(started.attempt, async (verified) => verified)).rejects.toThrow(
      'expired',
    )
  })
})
