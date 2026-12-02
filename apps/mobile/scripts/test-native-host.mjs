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
const result = spawnSync(
  'pnpm',
  // A case can run several real Git/native processes; the five-second unit default
  // is too short on hosted Intel. The complete job still has a ten-minute deadline.
  ['exec', 'vitest', 'run', 'test/native-integration-contract.test.mjs', '--testTimeout', '15000'],
  {
    cwd: mobile,
    env: {
      ...process.env,
      HOLI_NATIVE_CONTRACT_REQUIRED: '1',
      HOLI_NATIVE_CONTRACT_LIBGIT2: join(generated, 'lib/libgit2.a'),
      HOLI_NATIVE_CONTRACT_HEADERS: join(generated, 'include'),
    },
    stdio: 'inherit',
  },
)
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`Native host contract exited ${result.status}`)
