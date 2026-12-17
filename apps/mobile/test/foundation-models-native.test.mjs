import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

async function run(command, args, timeout) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => (output += chunk))
  child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk))
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeout)
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    if (timedOut) throw new Error(`${command} timed out after ${timeout}ms\n${output}`)
    return { code, output }
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null) child.kill('SIGKILL')
  }
}

test('production Swift request/session lifecycle with scripted generation', async (context) => {
  if (process.platform !== 'darwin') {
    context.skip('requires macOS and Xcode with FoundationModels')
    return
  }
  const developer = await run('/usr/bin/xcode-select', ['-p'], 10000)
  if (developer.code !== 0 || !developer.output.trim().endsWith('/Contents/Developer')) {
    context.skip('requires a selected full Xcode installation')
    return
  }
  const sdk = await run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-version'], 10000)
  expect(sdk.code, sdk.output).toBe(0)
  if (Number.parseInt(sdk.output, 10) < 26) {
    context.skip('requires macOS SDK 26 or newer for FoundationModels')
    return
  }
  const os = await run('/usr/bin/sw_vers', ['-productVersion'], 10000)
  expect(os.code, os.output).toBe(0)
  if (Number.parseInt(os.output, 10) < 26) {
    context.skip('requires macOS 26 or newer to load FoundationModels')
    return
  }
  const directory = await mkdtemp(join(tmpdir(), 'holi-foundation-models-'))
  try {
    const binary = join(directory, 'native-contract')
    const source = fileURLToPath(
      new URL('../App_Resources/iOS/src/HoliFoundationModels.swift', import.meta.url),
    )
    const contract = fileURLToPath(new URL('./foundation-models-native.swift', import.meta.url))
    const compile = await run(
      '/usr/bin/xcrun',
      [
        '--sdk',
        'macosx',
        'swiftc',
        '-swift-version',
        '5',
        '-parse-as-library',
        source,
        contract,
        '-o',
        binary,
      ],
      60000,
    )
    expect(compile.code, compile.output).toBe(0)
    const execute = await run(binary, [], 20000)
    expect(execute.code, execute.output).toBe(0)
    expect(execute.output).toContain('foundation-models native contract passed')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}, 100000)
