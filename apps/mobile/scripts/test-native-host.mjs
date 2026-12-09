import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'darwin') {
  throw new Error('The native host contract requires macOS and its Foundation SDK')
}
const build = spawnSync(process.execPath, ['scripts/build-libgit2-ios.mjs'], {
  cwd: mobile,
  env: { ...process.env, HOLI_LIBGIT2_HOST: '1' },
  stdio: 'inherit',
})
if (build.error) throw build.error
if (build.status !== 0) throw new Error(`Pinned host libgit2 build exited ${build.status}`)
const generated = join(mobile, '.native-deps/libgit2-1.9.7-host/install')
const native = join(mobile, 'App_Resources/iOS/src')
function compileHost(contract, name) {
  const host = join(mobile, '.native-deps', name)
  const compile = spawnSync(
    'xcrun',
    [
      'clang',
      '-g',
      '-fobjc-arc',
      '-fblocks',
      '-Wno-deprecated-declarations',
      `-I${native}`,
      `-I${generated}/include`,
      join(mobile, 'test', contract),
      ...[
        'HoliNativeGit',
        'HoliGitCancellation',
        'HoliManagedAcquisition',
        'HoliManagedIdentity',
        'HoliGitSnapshot',
        'HoliGitTree',
        'HoliGitCommit',
        'HoliGitIntegration',
        'HoliGitIntegrationJournal',
        'HoliGitIntegrationFiles',
      ].map((name) => join(native, `${name}.m`)),
      join(generated, 'lib/libgit2.a'),
      '-framework',
      'Foundation',
      '-framework',
      'Security',
      '-framework',
      'SystemConfiguration',
      '-liconv',
      '-lz',
      '-o',
      host,
    ],
    { cwd: mobile, stdio: 'inherit' },
  )
  if (compile.error) throw compile.error
  if (compile.status !== 0)
    throw new Error(`Native ${contract} host build exited ${compile.status}`)
  return host
}
const host = compileHost('native-commit-contract.m', 'working-copy-commit-host')
const integration = compileHost('native-integration-contract.m', 'working-copy-integration-host')
const acquisition = compileHost('native-acquisition-contract.m', 'working-copy-acquisition-host')
const result = spawnSync(
  'pnpm',
  // A case can run several real Git/native processes; the five-second unit default
  // is too short on hosted Intel. The complete job still has a ten-minute deadline.
  [
    'exec',
    'vitest',
    'run',
    'test/native-integration-contract.test.mjs',
    'test/native-commit-contract.test.mjs',
    'test/native-commit-safety.test.mjs',
    'test/native-acquisition-contract.test.mjs',
    '--testTimeout',
    '15000',
  ],
  {
    cwd: mobile,
    env: {
      ...process.env,
      HOLI_NATIVE_CONTRACT_REQUIRED: '1',
      HOLI_NATIVE_CONTRACT_LIBGIT2: join(generated, 'lib/libgit2.a'),
      HOLI_NATIVE_CONTRACT_HEADERS: join(generated, 'include'),
      HOLI_NATIVE_HOST: host,
      HOLI_NATIVE_INTEGRATION_HOST: integration,
      HOLI_NATIVE_ACQUISITION_HOST: acquisition,
    },
    stdio: 'inherit',
  },
)
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`Native host contract exited ${result.status}`)
