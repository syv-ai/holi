import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, realpathSync } from 'node:fs'
import {
  cp,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import { pipeline } from 'node:stream/promises'
import { spawnSync } from 'node:child_process'
import https from 'node:https'
import { patchCancellation } from './libgit2-cancellation-patch.mjs'

const SOURCE_URL = 'https://github.com/libgit2/libgit2/archive/refs/tags/v1.9.7.tar.gz'
const SOURCE_SHA256 = '1a4fbe7589e814777ae76b64734ad80f4ecad22cd33a22682a2aaea4ae5375e7'

export async function buildLibgit2(options = {}) {
  options = { args: process.argv.slice(2), ...options }
  const root = options.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const host = process.env.HOLI_LIBGIT2_HOST === '1'
  const sdkName = process.env.HOLI_IOS_SDK ?? 'iphonesimulator'
  if (!host && !['iphonesimulator', 'iphoneos'].includes(sdkName))
    throw new Error(`Unsupported iOS SDK: ${sdkName}`)
  const device = sdkName === 'iphoneos'
  const generated = join(root, `.native-deps/libgit2-1.9.7-${host ? 'host' : sdkName}`)
  const archive = join(generated, 'libgit2-1.9.7.tar.gz')
  const source = join(generated, 'source')
  const build = join(generated, 'build')
  const prefix = join(generated, 'install')
  const url = options.sourceUrl ?? SOURCE_URL
  const sha256 = options.sourceSha256 ?? SOURCE_SHA256
  const patchVersion = 'holi-isolated-config-strict-redirect-cancellation-v5'
  const simulator = !host && !device
  const rebuild = options.args.includes('--rebuild')
  const keyOnly = options.args.includes('--cache-key')

  async function patchRepository(sourceRoot) {
    const driverPath = join(sourceRoot, 'src/libgit2/merge_driver.c')
    let driver = await readFile(driverPath, 'utf8')
    const isolatedDriver =
      'if (default_driver && !strcmp(default_driver, "holi-isolated-text")) { *out = merge_driver_name__text; return 0; }'
    if (!driver.includes(isolatedDriver)) {
      const lookup = 'if ((error = git_attr_get(&value, repo, 0, path, "merge")) < 0)'
      if (driver.split(lookup).length !== 2)
        throw new Error('Unexpected libgit2 merge attribute lookup')
      driver = driver.replace(lookup, isolatedDriver + String.fromCharCode(10, 9) + lookup)
      await writeFile(driverPath, driver)
    }

    const repositoryPath = join(sourceRoot, 'src/libgit2/repository.c')
    let repository = await readFile(repositoryPath, 'utf8')
    const signature = 'int git_repository_open_ext('
    if (repository.split(signature).length !== 2)
      throw new Error('Unexpected libgit2 repository.c open_ext definition')
    const start = repository.indexOf(signature)
    const brace = repository.indexOf('{', start)
    if (brace < 0) throw new Error('Could not locate open_ext body')
    let depth = 0
    let end = -1
    for (let i = brace; i < repository.length; i++) {
      if (repository[i] === '{') depth++
      if (repository[i] === '}' && --depth === 0) {
        end = i + 1
        break
      }
    }
    if (end < 0) throw new Error('Could not parse open_ext body')
    const original = repository.slice(start, end)
    const declaration =
      'int git_repository_open_holi(git_repository **out, const char *path, unsigned int flags, const char *ceiling_dirs, git_config *isolated_config)'
    if (repository.includes('git_repository_open_holi')) {
      if (!repository.includes(declaration))
        throw new Error('Conflicting existing git_repository_open_holi patch')
    } else {
      let duplicate = original.replace(signature, 'int git_repository_open_holi(')
      const parameterEnd = duplicate.indexOf(
        ')',
        duplicate.indexOf('int git_repository_open_holi('),
      )
      if (parameterEnd < 0) throw new Error('Could not parse open_ext parameters')
      duplicate = `${duplicate.slice(0, parameterEnd)}, git_config *isolated_config${duplicate.slice(parameterEnd)}`
      const allocation = 'repo = repository_alloc();\n\tGIT_ERROR_CHECK_ALLOC(repo);'
      if (duplicate.split(allocation).length !== 2)
        throw new Error('Unexpected repository allocation')
      duplicate = duplicate.replace(
        allocation,
        `${allocation}\n\tif ((error = git_repository_set_config(repo, isolated_config)) < 0)\n\t\tgoto cleanup;`,
      )
      repository = `${repository.slice(0, end)}\n\n${duplicate}${repository.slice(end)}`
      await writeFile(repositoryPath, repository)
    }
    const headerPath = join(sourceRoot, 'include/git2/repository.h')
    let header = await readFile(headerPath, 'utf8')
    if (!header.includes('git_repository_open_holi')) {
      const anchor = 'GIT_EXTERN(int) git_repository_open_ext('
      if (header.split(anchor).length !== 2)
        throw new Error('Unexpected libgit2 repository.h open_ext declaration')
      header = header.replace(
        anchor,
        `GIT_EXTERN(int) git_repository_open_holi(git_repository **out, const char *path, unsigned int flags, const char *ceiling_dirs, git_config *isolated_config);\n${anchor}`,
      )
      await writeFile(headerPath, header)
    }
  }

  async function patchRedirects(sourceRoot) {
    const path = join(sourceRoot, 'src/libgit2/transports/http.c')
    const source = await readFile(path, 'utf8')
    const anchor = 'if (allow_replay && git_http_response_is_redirect(response)) {'
    if (source.split(anchor).length !== 2) throw new Error('Unexpected libgit2 redirect handler')
    await writeFile(
      path,
      source.replace(
        anchor,
        `${anchor}\n\t\tif (transport->owner->connect_opts.follow_redirects == GIT_REMOTE_REDIRECT_NONE) {\n\t\t\tgit_error_set(GIT_ERROR_HTTP, "redirects are disabled");\n\t\t\treturn -1;\n\t\t}`,
      ),
    )
  }

  const runProcess =
    options.runTool ?? ((command, args, processOptions) => spawnSync(command, args, processOptions))
  function run(command, args) {
    const result = runProcess(command, args, { cwd: root, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${command} exited ${result.status}`)
  }

  async function download(target = url, redirects = 0, destination = archive) {
    if (redirects > 5) throw new Error('libgit2 archive download exceeded redirect limit')
    const response = await new Promise((resolve, reject) => {
      const request = https.get(target, { timeout: 30_000 }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume()
          resolve({ redirect: new URL(res.headers.location, target).href })
        } else if (res.statusCode !== 200) {
          reject(new Error(`libgit2 download returned HTTP ${res.statusCode}`))
        } else resolve({ response: res })
      })
      request.setTimeout(30_000, () => request.destroy(new Error('libgit2 download timed out')))
      request.on('error', reject)
    })
    if (response.redirect) return download(response.redirect, redirects + 1, destination)
    await pipeline(response.response, createWriteStream(destination))
  }

  async function checksum(path) {
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex')
  }

  function toolOutput(command, args) {
    const result = runProcess(command, args, { cwd: root, encoding: 'utf8' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${command} exited ${result.status}: ${result.stderr}`)
    return result.stdout.trim()
  }

  async function installManifest(directory) {
    const files = []
    async function visit(path, relative = '') {
      for (const entry of (await readdir(path, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const child = join(path, entry.name)
        const name = relative ? `${relative}/${entry.name}` : entry.name
        const stat = await lstat(child)
        if (stat.isSymbolicLink()) throw new Error(`Unexpected symlink in libgit2 install: ${name}`)
        if (stat.isDirectory()) await visit(child, name)
        else if (stat.isFile() && relative === '' && entry.name === '.holi-cache-receipt.json')
          continue
        else if (stat.isFile()) files.push({ path: name, sha256: await checksum(child) })
        else throw new Error(`Unexpected entry in libgit2 install: ${name}`)
      }
    }
    await visit(directory)
    return files
  }

  const receiptPath = join(prefix, '.holi-cache-receipt.json')
  const identity = async () => {
    const sdkPath = toolOutput('xcrun', ['--sdk', sdkName, '--show-sdk-path'])
    const sdkVersion = toolOutput('xcrun', ['--sdk', sdkName, '--show-sdk-version'])
    const compilerPath = toolOutput('xcrun', ['--sdk', sdkName, '--find', 'clang'])
    const compilerVersion = toolOutput(compilerPath, ['--version'])
    const xcode = toolOutput('xcodebuild', ['-version'])
    const cmake = toolOutput('cmake', ['--version'])
    const builderHash = await checksum(fileURLToPath(import.meta.url))
    const toolchainFile = process.env.CMAKE_TOOLCHAIN_FILE ?? null
    const toolchainSha256 = toolchainFile ? await checksum(resolve(root, toolchainFile)) : null
    return {
      sourceSha256: sha256,
      builderSha256: builderHash,
      cancellationPatchSha256,
      patches: patchVersion,
      sdk: sdkName,
      sdkPath,
      sdkVersion,
      compilerPath,
      compilerVersion,
      xcode,
      cmake,
      host: `${process.platform}-${process.arch}`,
      hostVersion: release(),
      architectures: 'arm64;x86_64',
      deploymentTarget: '26.0',
      buildEnvironment: Object.fromEntries(
        [
          'CMAKE_BUILD_TYPE',
          'CMAKE_TOOLCHAIN_FILE',
          'CC',
          'CXX',
          'CFLAGS',
          'CXXFLAGS',
          'CPPFLAGS',
          'LDFLAGS',
          'SDKROOT',
          'SOURCE_DATE_EPOCH',
        ].map((name) => [name, process.env[name] ?? null]),
      ),
      toolchainSha256,
    }
  }

  const cancellationPatchSha256 = await checksum(
    fileURLToPath(new URL('./libgit2-cancellation-patch.mjs', import.meta.url)),
  )
  const cacheIdentity = simulator ? await identity() : null
  const identityHash = cacheIdentity
    ? createHash('sha256').update(JSON.stringify(cacheIdentity)).digest('hex')
    : null
  if (keyOnly) {
    if (!simulator) throw new Error('--cache-key is only available for the simulator')
    console.log(`holi-libgit2-ios-${identityHash}`)
    return
  }

  async function validSimulatorInstall() {
    try {
      const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
      if (receipt.identityHash !== identityHash) return false
      const actual = await installManifest(prefix)
      if (JSON.stringify(actual) !== JSON.stringify(receipt.files)) return false
      return (
        actual.some((file) => file.path === 'lib/libgit2.a') &&
        actual.some((file) => file.path === 'include/git2.h') &&
        actual.some((file) => file.path === 'COPYING') &&
        actual.some((file) => file.path === 'SOURCE.txt')
      )
    } catch {
      return false
    }
  }

  async function materializeSimulatorInstall() {
    const destination = join(root, 'App_Resources/iOS/libgit2')
    await mkdir(destination, { recursive: true })
    await copyFile(join(prefix, 'lib/libgit2.a'), join(destination, 'libgit2.a'))
    await rm(join(destination, 'include'), { recursive: true, force: true })
    await cp(join(prefix, 'include'), join(destination, 'include'), { recursive: true })
    await copyFile(join(prefix, 'COPYING'), join(destination, 'COPYING.txt'))
    await copyFile(join(prefix, 'SOURCE.txt'), join(destination, 'SOURCE.txt'))
  }

  await mkdir(generated, { recursive: true })
  if (simulator && !rebuild && (await validSimulatorInstall())) {
    await materializeSimulatorInstall()
    console.log(`Reused validated libgit2 simulator install ${identityHash}`)
    return
  }
  if (simulator) await rm(prefix, { recursive: true, force: true })
  if ((await checksum(archive).catch(() => null)) !== sha256) {
    await rm(archive, { force: true })
    const temporary = `${archive}.${process.pid}.${randomUUID()}.tmp`
    try {
      if (options.downloadArchive) await options.downloadArchive(url, temporary)
      else await download(url, 0, temporary)
      const digest = await checksum(temporary)
      if (digest !== sha256) throw new Error(`libgit2 archive SHA-256 mismatch: ${digest}`)
      await rename(temporary, archive)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  const stamp = join(generated, 'build-stamp')
  const expectedStamp = `${sha256}\n${patchVersion}\n${cancellationPatchSha256}\n`
  if ((await readFile(stamp, 'utf8').catch(() => null)) !== expectedStamp) {
    await rm(source, { recursive: true, force: true })
    await rm(build, { recursive: true, force: true })
    await rm(prefix, { recursive: true, force: true })
    await mkdir(source, { recursive: true })
    run('tar', ['-xzf', archive, '--strip-components=1', '-C', source])
    await patchRepository(source)
    await patchRedirects(source)
    await patchCancellation(source)
    await writeFile(stamp, expectedStamp)
  }
  if (!host) {
    await rm(build, { recursive: true, force: true })
    await rm(prefix, { recursive: true, force: true })
  }
  const sdkPath = host ? null : toolOutput('xcrun', ['--sdk', sdkName, '--show-sdk-path'])
  const cmakeOptions = [
    '-S',
    source,
    '-B',
    build,
    '-G',
    'Unix Makefiles',
    '-DCMAKE_INSTALL_PREFIX=' + prefix,
    '-DBUILD_SHARED_LIBS=OFF',
    '-DBUILD_TESTS=OFF',
    '-DBUILD_CLI=OFF',
    '-DBUILD_EXAMPLES=OFF',
    '-DUSE_HTTPS=SecureTransport',
    '-DUSE_SSH=OFF',
    '-DUSE_BUNDLED_ZLIB=ON',
    '-DUSE_HTTP_PARSER=builtin',
    '-DREGEX_BACKEND=builtin',
  ]
  if (!host)
    cmakeOptions.push(
      '-DCMAKE_SYSTEM_NAME=iOS',
      `-DCMAKE_OSX_ARCHITECTURES=${device ? 'arm64' : 'arm64;x86_64'}`,
      `-DCMAKE_OSX_SYSROOT=${sdkPath}`,
      '-DCMAKE_OSX_DEPLOYMENT_TARGET=26.0',
    )
  run('cmake', cmakeOptions)
  run('cmake', ['--build', build, '--config', 'Release', '--parallel'])
  run('cmake', ['--install', build, '--config', 'Release'])
  if (!host) {
    if (simulator) {
      await copyFile(join(source, 'COPYING'), join(prefix, 'COPYING'))
      await writeFile(
        join(prefix, 'SOURCE.txt'),
        `libgit2 1.9.7\nSource: ${url}\nSHA-256: ${sha256}\n`,
      )
      const files = await installManifest(prefix)
      if (
        !files.some((file) => file.path === 'lib/libgit2.a') ||
        !files.some((file) => file.path === 'include/git2.h') ||
        !files.some((file) => file.path === 'COPYING') ||
        !files.some((file) => file.path === 'SOURCE.txt')
      )
        throw new Error('libgit2 simulator install is incomplete')
      await materializeSimulatorInstall()
      const temporaryReceipt = `${receiptPath}.${process.pid}.tmp`
      await writeFile(temporaryReceipt, JSON.stringify({ identityHash, files }) + '\n')
      await rename(temporaryReceipt, receiptPath)
    } else {
      const destination = join(root, 'App_Resources/iOS/libgit2', ...(device ? ['iphoneos'] : []))
      await mkdir(destination, { recursive: true })
      await copyFile(join(prefix, 'lib/libgit2.a'), join(destination, 'libgit2.a'))
      await cp(join(prefix, 'include'), join(destination, 'include'), { recursive: true })
      await copyFile(join(source, 'COPYING'), join(destination, 'COPYING.txt'))
      await writeFile(
        join(destination, 'SOURCE.txt'),
        `libgit2 1.9.7\nSource: ${url}\nSHA-256: ${sha256}\n`,
      )
    }
  }
  console.log(`Built pinned libgit2 ${sha256} for ${host ? 'macOS host' : sdkName}`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildLibgit2()
}
