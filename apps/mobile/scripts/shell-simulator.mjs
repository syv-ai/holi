import { runCommand } from './ios-phase-receipts.mjs'

const cwd = new URL('..', import.meta.url).pathname

export async function runShellSimulator() {
  if (process.platform !== 'darwin') throw new Error('Shell acceptance requires macOS and Xcode')
  await runCommand('xcodebuild', ['-version'], { cwd })
  throw new Error(
    'The native shell XCTest project and owned-simulator lifecycle are not yet integrated',
  )
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runShellSimulator().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
