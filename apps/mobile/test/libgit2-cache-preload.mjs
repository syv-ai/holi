import { EventEmitter } from 'node:events'
import childProcess from 'node:child_process'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

const originalSpawnSync = childProcess.spawnSync
childProcess.spawnSync = (command, args, options) => {
  const sdk = args[args.indexOf('--sdk') + 1]
  let stdout
  if (command === 'xcrun') {
    if (args.includes('--show-sdk-path')) stdout = process.env.TEST_SDK_PATH ?? `/fake/${sdk}`
    else if (args.includes('--show-sdk-version')) stdout = process.env.TEST_SDK_VERSION ?? '26.2'
    else if (args.includes('--find')) stdout = process.env.TEST_COMPILER_PATH ?? '/fake/bin/clang'
  } else if (command === 'xcodebuild') {
    stdout = process.env.TEST_XCODE_VERSION ?? 'Xcode 26.2\nBuild version 17C52'
  } else if (command === 'cmake') {
    stdout = process.env.TEST_CMAKE_VERSION ?? 'cmake version 4.0.0'
  } else if (command === (process.env.TEST_COMPILER_PATH ?? '/fake/bin/clang')) {
    stdout = process.env.TEST_COMPILER_VERSION ?? 'Apple clang version 17.0.0'
  } else {
    return originalSpawnSync(command, args, options)
  }
  return { status: 0, stdout: `${stdout}\n`, stderr: '', error: undefined }
}
syncBuiltinESMExports()

https.get = () => {
  const request = new EventEmitter()
  request.setTimeout = () => request
  request.destroy = (error) => {
    queueMicrotask(() => request.emit('error', error))
    return request
  }
  queueMicrotask(() => request.emit('error', new Error('offline test: network disabled')))
  return request
}
