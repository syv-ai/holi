import { createServer } from 'node:http'
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { verifyCodexTuiProvenance } from '../../../scripts/codex-tui-provenance.mjs'
import { listNativeProcesses, listPtySession } from './production-native-processes.mjs'

async function refuseSystemCodexConfiguration() {
  try {
    await lstat('/etc/codex')
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw new Error('Cannot verify absence of Codex system configuration at /etc/codex', {
      cause: error,
    })
  }
  throw new Error('Production Codex fixture refuses system configuration at /etc/codex')
}

function sanitizedRoute(target) {
  try {
    const pathname = target.startsWith('/') ? target.split(/[?#]/, 1)[0] : new URL(target).pathname
    const route =
      pathname.match(/(?:\/v1)?\/(?:responses|chat\/completions|generate(?:content)?)(?=\/|$)/i) ??
      pathname.match(/(?:\/v1)?\/models(?=\/|$)/i)
    return route?.[0].toLowerCase() ?? '<other>'
  } catch {
    return '<other>'
  }
}

export async function stageProductionCodex({ root, run, signal, installation }) {
  signal?.throwIfAborted()
  await refuseSystemCodexConfiguration()
  const base = resolve(root)
  const target = resolve(installation ?? join(base, 'codex-install'))
  if (!target.startsWith(base + sep)) throw new Error('Codex installation escaped its owned root')
  const rootReal = await realpath(base)
  const rootInfo = await lstat(base)
  if (!rootInfo.isDirectory() || rootInfo.uid !== process.getuid() || rootInfo.mode & 0o077)
    throw new Error('Codex staging root is not an owned private directory')
  if (installation === undefined) {
    await lstat(target).then(
      () => {
        throw new Error('Codex staging destination already exists')
      },
      (error) => {
        if (error.code !== 'ENOENT') throw error
      },
    )
    const home = join(base, 'codex-npm-home')
    await mkdir(home, { recursive: false, mode: 0o700 })
    const userConfig = join(home, 'user.npmrc')
    const globalConfig = join(home, 'global.npmrc')
    await writeFile(userConfig, 'ignore-scripts=true\naudit=false\nfund=false\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await writeFile(globalConfig, 'ignore-scripts=true\naudit=false\nfund=false\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await run(
      'npm',
      [
        'install',
        '--prefix',
        target,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--registry',
        'https://registry.npmjs.org/',
        '@openai/codex@0.166.0',
      ],
      {
        cwd: base,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          npm_config_userconfig: userConfig,
          npm_config_globalconfig: globalConfig,
          npm_config_cache: join(home, 'cache'),
          npm_config_ignore_scripts: 'true',
          npm_config_registry: 'https://registry.npmjs.org/',
        },
        signal,
        timeoutMs: 120000,
        failOnOutputLimit: true,
        label: 'pinned credential-free Codex installation',
      },
    )
  }
  signal?.throwIfAborted()
  const targetReal = join(rootReal, target.slice(base.length + 1))
  for (let path = targetReal; path !== rootReal; path = resolve(path, '..')) {
    const info = await lstat(path)
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Codex installation is not an owned directory')
  }
  if ((await realpath(targetReal)) !== targetReal)
    throw new Error('Codex installation escaped its owned root')
  const provenance = verifyCodexTuiProvenance(targetReal)
  for (let path = provenance.executable; path !== targetReal; path = resolve(path, '..')) {
    const info = await lstat(path)
    if (info.uid !== process.getuid() || info.mode & 0o022)
      throw new Error('Codex executable is not owned by the fixture user')
  }
  return { installation: targetReal, provenance }
}

export async function prepareProductionCodex({
  root,
  stageRoot = root,
  signal,
  installation,
  port,
}) {
  signal?.throwIfAborted()
  if (!installation) throw new Error('Codex must be staged before preparing the fixture')
  const staged = await stageProductionCodex({ root: stageRoot, signal, installation })
  signal?.throwIfAborted()
  const { provenance } = staged
  const config = join(root, 'codex-home')
  await mkdir(config, { mode: 0o700 })
  await writeFile(
    join(config, 'config.toml'),
    `sandbox_mode = "read-only"\nmodel = "gpt-5.1-codex-mini"\nmodel_provider = "synthetic"\nweb_search = "disabled"\ncheck_for_update_on_startup = false\n\n[model_providers.synthetic]\nname = "Synthetic local fixture"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n\n[analytics]\nenabled = false\n`,
    { mode: 0o600, flag: 'wx' },
  )
  const requests = []
  let requestLogOverflow = false
  const sockets = new Set()
  const server = createServer((request, response) => {
    const entry = {
      method: request.method,
      path: sanitizedRoute(request.url),
      bytes: 0,
      completion: 'incomplete',
    }
    if (requests.length < 32) requests.push(entry)
    else requestLogOverflow = true
    request.on('data', (chunk) => {
      const bytes = entry.bytes + chunk.length
      entry.bytes = Math.min(bytes, 65536)
      if (bytes > 65536) {
        entry.completion = 'oversized'
        request.destroy()
      }
    })
    request.on('end', () => {
      entry.completion = 'complete'
      response.writeHead(503, { 'content-type': 'application/json', connection: 'close' })
      response.end(
        '{"error":{"message":"Synthetic Codex endpoint does not serve model responses"}}',
      )
    })
  })
  server.on('connection', (socket) => {
    socket.unref()
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise((resolve, reject) =>
    server.listen(port, '127.0.0.1', resolve).once('error', reject),
  )
  server.unref()
  return {
    provenance,
    executable: provenance.executable,
    config,
    installation: staged.installation,
    endpoint: `http://127.0.0.1:${port}`,
    port,
    requests,
    get requestLogOverflow() {
      return requestLogOverflow
    },
    async close({ ptySession } = {}) {
      if (process.platform === 'linux') {
        const native = await listNativeProcesses({ executable: provenance.executable })
        const pty = ptySession === undefined ? [] : await listPtySession(ptySession)
        if (native.length || pty.length)
          throw new Error('Refusing to close Codex transport while native or PTY processes remain')
      }
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        for (const socket of sockets) socket.destroy()
      })
    },
  }
}
