import { createServer } from 'node:https'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  chmod,
  rm,
  lstat,
  copyFile,
  rename,
  symlink,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'

const exec = promisify(execFile)

export async function createManagedGitFixture(parent) {
  const root = join(parent, 'managed-fixture')
  await mkdir(join(root, 'repos/fixture'), { recursive: true })
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    HOME: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  }
  const gitBytes = async (cwd, ...args) =>
    (await exec('git', ['-C', cwd, ...args], { env, encoding: 'buffer', timeout: 15000 })).stdout
  const git = async (cwd, ...args) => (await gitBytes(cwd, ...args)).toString().trim()
  const cert = join(root, 'cert.pem'),
    key = join(root, 'key.pem')
  await exec(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { env, timeout: 15000 },
  )
  const seed = join(root, 'seed'),
    bare = join(root, 'repos/fixture/vault.git')
  await mkdir(seed)
  await git(seed, 'init', '--initial-branch=main')
  await git(seed, 'config', 'user.name', 'Holi fixture')
  await git(seed, 'config', 'user.email', 'fixture@example.invalid')
  await writeFile(join(seed, 'main.md'), 'main branch bytes\n')
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'main fixture')
  await git(seed, 'checkout', '-b', 'review/mobile')
  await mkdir(join(seed, 'assets'))
  await writeFile(join(seed, 'selected.md'), 'selected branch bytes\n')
  await writeFile(
    join(seed, 'assets/binary.bin'),
    Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
  )
  await writeFile(join(seed, 'run.sh'), '#!/bin/sh\nexit 0\n')
  await chmod(join(seed, 'run.sh'), 0o755)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'selected fixture')
  const selectedHead = await git(seed, 'rev-parse', 'HEAD')
  const protectedBranches = []
  for (const [name, path] of [
    ['secret', '.env'],
    ['local', 'USER.local.md'],
    ['ignored', 'node_modules/private.md'],
  ]) {
    await git(seed, 'checkout', '-B', `blocked/${name}`, selectedHead)
    if (path.includes('/')) await mkdir(join(seed, path, '..'), { recursive: true })
    await writeFile(join(seed, path), 'protected fixture bytes\n')
    await git(seed, 'add', '--force', path)
    await git(seed, 'commit', '-m', `protected ${name}`)
    protectedBranches.push(`blocked/${name}`)
  }
  await git(seed, 'checkout', 'review/mobile')
  const blob = await git(seed, 'rev-parse', `${selectedHead}:main.md`)
  const treePath = join(root, 'case-tree')
  await writeFile(
    treePath,
    Buffer.concat(
      ['Alias.md', 'alias.md'].map((name) =>
        Buffer.concat([Buffer.from(`100644 ${name}\0`), Buffer.from(blob, 'hex')]),
      ),
    ),
  )
  const tree = await git(seed, 'hash-object', '-t', 'tree', '-w', treePath)
  const collision = await git(
    seed,
    'commit-tree',
    tree,
    '-p',
    selectedHead,
    '-m',
    'case collision fixture',
  )
  await git(seed, 'update-ref', 'refs/heads/blocked/collision', collision)
  protectedBranches.push('blocked/collision')
  await exec('git', ['clone', '--bare', seed, bare], { env, timeout: 15000 })
  await git(bare, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  await git(bare, 'config', 'http.receivepack', 'true')
  const password = randomBytes(24).toString('hex'),
    username = 'x-access-token'
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  const tls = { cert: await readFile(cert), key: await readFile(key) }
  const requests = [],
    listenerSockets = new Set(),
    collectorSockets = new Set(),
    children = new Set(),
    stalledResponses = new Set(),
    transports = new Map()
  let collectorRequests = 0,
    backendFailures = 0
  let collectorConnections = 0
  const collector = createServer(tls, (_request, response) => {
    collectorRequests++
    response.writeHead(500)
    response.end()
  })
  collector.on('connection', (socket) => {
    collectorConnections++
    collectorSockets.add(socket)
    socket.on('close', () => collectorSockets.delete(socket))
  })
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve))
  const additionalRemotes = new Map()
  const server = createServer(tls, (request, response) => {
    const url = new URL(request.url, 'https://127.0.0.1')
    if (url.pathname.startsWith('/fixture/drop.git/')) {
      request.socket.destroy()
      return
    }
    const repositoryPath = url.pathname.replace(
      /\/(?:info\/refs|git-upload-pack|git-receive-pack)$/,
      '',
    )
    const additionalRemote = additionalRemotes.get(repositoryPath)
    const authenticated = request.headers.authorization === authorization
    const observed = {
      path: url.pathname,
      service: url.searchParams.get('service'),
      method: request.method,
      authenticated,
      closed: false,
    }
    requests.push(observed)
    request.socket.once('close', () => {
      observed.closed = true
    })
    if (url.pathname.startsWith('/fixture/redirect.git/')) {
      response.writeHead(302, {
        Location: `https://127.0.0.1:${collector.address().port}/fixture/collector.git/info/refs${url.search}`,
      })
      response.end()
      return
    }
    if (!authenticated) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="disposable Git fixture"' })
      response.end()
      return
    }
    const transport = additionalRemote?.transport ?? transports.get(repositoryPath) ?? 'normal'
    const stalled =
      (transport === 'stall-advertisement' && url.pathname.endsWith('/info/refs')) ||
      (transport === 'stall-pack' && url.pathname.endsWith('/git-upload-pack')) ||
      (transport === 'stall-push' && url.pathname.endsWith('/git-receive-pack'))
    if (transport === 'drop') {
      request.socket.destroy()
      return
    }
    if (stalled) {
      stalledResponses.add(response)
      response.once('close', () => stalledResponses.delete(response))
      request.resume()
      return
    }
    if (url.pathname.startsWith('/fixture/forbidden.git/')) {
      response.writeHead(403)
      response.end()
      return
    }
    if (
      !/^\/fixture\/vault\.git\/(info\/refs|git-upload-pack|git-receive-pack)$/.test(
        url.pathname,
      ) &&
      !additionalRemote
    ) {
      response.writeHead(404)
      response.end()
      return
    }
    const withholdPushResult =
      transport === 'stall-push-result' && url.pathname.endsWith('/git-receive-pack')
    if (withholdPushResult) {
      stalledResponses.add(response)
      response.once('close', () => stalledResponses.delete(response))
    }
    const child = spawn('git', ['http-backend'], {
      detached: true,
      env: {
        ...env,
        GIT_PROJECT_ROOT: join(root, 'repos'),
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        CONTENT_LENGTH: request.headers['content-length'] ?? '',
        REMOTE_USER: 'fixture',
        SERVER_PROTOCOL: 'HTTP/1.1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.add(child)
    const truncate =
      (transport === 'partial' || additionalRemote?.partial) &&
      url.pathname.endsWith('/git-upload-pack')
    let truncated = false
    const send = (chunk) => {
      if (!truncate) {
        response.write(chunk)
        return
      }
      if (truncated || !chunk.length) return
      truncated = true
      response.write(chunk.subarray(0, Math.min(8, chunk.length)), () => response.destroy())
    }
    let headers = Buffer.alloc(0),
      sent = false
    child.stdout.on('data', (chunk) => {
      if (withholdPushResult) return
      if (sent) {
        send(chunk)
        return
      }
      headers = Buffer.concat([headers, chunk])
      const boundary = headers.indexOf('\r\n\r\n')
      if (boundary < 0) {
        if (headers.length > 65536) child.kill()
        return
      }
      const fields = {},
        lines = headers.subarray(0, boundary).toString().split('\r\n')
      let status = 200
      for (const line of lines) {
        const separator = line.indexOf(':')
        if (separator < 0) continue
        const name = line.slice(0, separator),
          value = line.slice(separator + 1).trim()
        if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0])
        else fields[name] = value
      }
      response.writeHead(status, fields)
      send(headers.subarray(boundary + 4))
      sent = true
    })
    child.stderr.resume()
    child.on('error', () => {
      backendFailures++
      response.destroy()
    })
    child.on('close', (code) => {
      children.delete(child)
      if (code !== 0) backendFailures++
      observed.backendCompleted = code === 0
      if (withholdPushResult) return
      if (!sent && !response.headersSent) response.writeHead(502)
      if (!truncate) response.end()
      else response.destroy()
    })
    child.stdin.on('error', () => {})
    request.pipe(child.stdin)
  })
  server.on('connection', (socket) => {
    listenerSockets.add(socket)
    socket.on('close', () => listenerSockets.delete(socket))
  })
  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.removeListener('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(0, '127.0.0.1')
    })
  } catch (error) {
    for (const socket of [...listenerSockets, ...collectorSockets]) socket.destroy()
    try {
      await new Promise((resolve, reject) =>
        collector.close((closeError) => (closeError ? reject(closeError) : resolve())),
      )
      await rm(key, { force: true })
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Managed Git listener setup rollback failed')
    }
    throw error
  }
  const port = server.address().port
  const origin = `https://127.0.0.1:${port}`
  const endpoint = `${origin}/fixture/vault.git`
  let available = true
  const offline = async () => {
    if (!available) return
    const listenerClosed = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
    server.closeAllConnections()
    for (const socket of listenerSockets) socket.destroy()
    await listenerClosed
    available = false
    const deadline = Date.now() + 5000
    while (children.size && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25))
    if (children.size) throw new Error('Fixture backend did not drain before offline recovery')
  }
  const online = async () => {
    if (available) return
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    available = true
  }
  return {
    root,
    seed,
    bare,
    cert,
    env,
    git,
    gitBytes,
    async addRemote(remote, { partial = false } = {}) {
      if (!/^[a-z0-9-]+\/[a-z0-9-]+$/.test(remote) || additionalRemotes.has(`/${remote}.git`))
        throw new Error('Invalid disposable remote alias')
      const target = join(root, 'repos', `${remote}.git`)
      await mkdir(dirname(target), { recursive: true })
      await symlink(bare, target)
      additionalRemotes.set(`/${remote}.git`, {
        partial,
        transport: partial ? 'partial' : 'normal',
      })
      return `${origin}/${remote}.git`
    },
    setTransport(remote, mode) {
      if (
        ![
          'normal',
          'partial',
          'drop',
          'stall-advertisement',
          'stall-pack',
          'stall-push',
          'stall-push-result',
        ].includes(mode)
      )
        throw new Error('Invalid disposable Git transport mode')
      const repositoryPath = remote === 'fixture/vault' ? '/fixture/vault.git' : `/${remote}.git`
      if (repositoryPath !== '/fixture/vault.git' && !additionalRemotes.has(repositoryPath))
        throw new Error('Unknown disposable remote alias')
      transports.set(repositoryPath, mode)
      const additionalRemote = additionalRemotes.get(repositoryPath)
      if (additionalRemote) additionalRemote.transport = mode
    },
    async withCanonicalOrigin(
      { root: checkout, remote },
      action,
      { managedIdentity = false } = {},
    ) {
      const expectedEndpoint = additionalRemotes.has(`/${remote}.git`)
        ? `${origin}/${remote}.git`
        : endpoint
      const config = join(checkout, '.git/config')
      const info = await lstat(config)
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        (await git(checkout, 'config', '--file', config, '--get-all', 'remote.origin.url')) !==
          expectedEndpoint
      )
        throw new Error('Expected the disposable managed fixture origin')
      const scratch = await mkdtemp(join(dirname(checkout), '.holi-ordinary-origin-'))
      const previous = join(scratch, 'original')
      const edited = join(scratch, 'config')
      const identityPath = join(checkout, '.git/holi-managed.json')
      const previousIdentity = join(scratch, 'original-identity')
      const editedIdentity = join(scratch, 'identity')
      let originalMoved = false
      let identityMoved = false
      const restore = async () => {
        if (identityMoved) {
          await rename(previousIdentity, identityPath)
          identityMoved = false
        }
        if (originalMoved) {
          await rename(previous, config)
          originalMoved = false
        }
      }
      try {
        if (managedIdentity) {
          const identityInfo = await lstat(identityPath)
          if (!identityInfo.isFile() || identityInfo.nlink !== 1)
            throw new Error('Expected the disposable managed fixture identity')
          const identity = JSON.parse(await readFile(identityPath, 'utf8'))
          if (identity.endpoint !== expectedEndpoint)
            throw new Error('Expected the disposable managed fixture endpoint')
          await writeFile(
            editedIdentity,
            JSON.stringify({ ...identity, endpoint: `https://github.com/${remote}.git` }),
            { flag: 'wx', mode: identityInfo.mode & 0o7777 },
          )
        }
        await copyFile(config, edited)
        await git(
          checkout,
          'config',
          '--file',
          edited,
          'remote.origin.url',
          `https://github.com/${remote}.git`,
        )
        await chmod(edited, info.mode & 0o7777)
        await rename(config, previous)
        originalMoved = true
        try {
          await rename(edited, config)
          if (managedIdentity) {
            await rename(identityPath, previousIdentity)
            identityMoved = true
          }
          try {
            if (managedIdentity) await rename(editedIdentity, identityPath)
            return await action(restore)
          } finally {
            await restore()
          }
        } finally {
          await restore()
        }
      } finally {
        if (!originalMoved && !identityMoved) await rm(scratch, { recursive: true, force: true })
      }
    },
    offline,
    online,
    get available() {
      return available
    },
    async divergentHistory(branch = 'review/divergent') {
      await git(seed, 'checkout', '-B', branch, selectedHead)
      await writeFile(join(seed, 'peer.md'), 'peer contribution\n')
      await git(seed, 'add', 'peer.md')
      await git(seed, 'commit', '-m', 'independent peer contribution')
      const tip = await git(seed, 'rev-parse', 'HEAD')
      await git(seed, 'push', bare, `HEAD:refs/heads/${branch}`)
      await git(bare, 'update-ref', `refs/heads/${branch}`, selectedHead)
      return { branch, base: selectedHead, peerTip: tip }
    },
    async retainedHistory(branch = 'review/retained', oursBranch = 'retained-ours') {
      await git(seed, 'checkout', '-B', branch, selectedHead)
      const baseFiles = {
        'note.md': 'base text\n',
        'conflict.bin': Buffer.from([0, 1, 2, 255]),
        'deleted.md': 'base deleted\n',
        'absent.md': 'base absent\n',
        'shape-dir/base.md': 'base directory\n',
        'shape-file/base.md': 'base directory\n',
      }
      const write = async (files) => {
        for (const [path, bytes] of Object.entries(files)) {
          await mkdir(join(seed, path, '..'), { recursive: true })
          await writeFile(join(seed, path), bytes)
        }
      }
      await write(baseFiles)
      await git(seed, 'add', '-A')
      await git(seed, 'commit', '-m', 'retained conflict baseline')
      const base = await git(seed, 'rev-parse', 'HEAD')
      await rm(join(seed, 'absent.md'))
      await rm(join(seed, 'shape-file'), { recursive: true })
      await write({
        'note.md': 'ours text\n',
        'conflict.bin': Buffer.from([0, 3, 2, 255]),
        'added.md': 'ours addition\n',
        'deleted.md': 'ours modified\n',
        'shape-dir/base.md': 'ours directory edit\n',
        'shape-file': 'ours file replacement\n',
      })
      await chmod(join(seed, 'note.md'), 0o755)
      await git(seed, 'add', '-A')
      await git(seed, 'commit', '-m', 'local retained conflicts')
      const ours = await git(seed, 'rev-parse', 'HEAD')
      await git(seed, 'checkout', '--detach', base)
      await rm(join(seed, 'deleted.md'))
      await rm(join(seed, 'shape-dir'), { recursive: true })
      await write({
        'note.md': 'theirs text\n',
        'conflict.bin': Buffer.from([0, 4, 2, 255]),
        'added.md': 'theirs addition\n',
        'absent.md': 'theirs modified\n',
        'shape-dir': 'theirs file replacement\n',
        'shape-file/base.md': 'theirs directory edit\n',
        'clean.md': 'incoming clean\n',
      })
      await git(seed, 'add', '-A')
      await git(seed, 'commit', '-m', 'peer retained conflicts')
      const incoming = await git(seed, 'rev-parse', 'HEAD')
      await git(
        seed,
        'push',
        bare,
        `${incoming}:refs/heads/${branch}`,
        `${ours}:refs/heads/${oursBranch}`,
      )
      await git(bare, 'update-ref', `refs/heads/${branch}`, ours)
      const trees = await Promise.all(
        [base, ours, incoming].map(async (oid) =>
          (await gitBytes(seed, 'ls-tree', '-rz', oid))
            .toString()
            .split('\0')
            .filter(Boolean)
            .map((record) => {
              const [, mode, blob, path] = record.match(/^([0-9]+) blob ([0-9a-f]+)\t(.*)$/s)
              return { mode, blob, path }
            }),
        ),
      )
      const conflicts = [
        'note.md',
        'conflict.bin',
        'added.md',
        'deleted.md',
        'absent.md',
        'shape-dir',
        'shape-dir/base.md',
        'shape-file',
        'shape-file/base.md',
      ]
      const stages = trees.flatMap((entries, index) =>
        entries
          .filter(({ path }) => conflicts.includes(path))
          .map((entry) => ({ ...entry, stage: index + 1 })),
      )
      const clean = trees[1]
        .filter(({ path }) => !conflicts.includes(path))
        .concat(trees[2].filter(({ path }) => path === 'clean.md'))
      const index = [...stages, ...clean.map((entry) => ({ ...entry, stage: 0 }))]
        .map(({ mode, blob, stage, path }) => `${mode} ${blob} ${stage}\t${path}`)
        .sort()
      return { branch, base, ours, incoming, stages, index, oursEntries: trees[1] }
    },
    async retainedRenameHistory() {
      const branch = 'review/retained-renames'
      await git(seed, 'checkout', '-B', branch, selectedHead)
      await writeFile(join(seed, 'original-name.md'), 'same contents through the rename\n')
      await git(seed, 'add', 'original-name.md')
      await git(seed, 'commit', '-m', 'rename baseline')
      const base = await git(seed, 'rev-parse', 'HEAD')
      await git(seed, 'mv', 'original-name.md', 'ours-name.md')
      await git(seed, 'commit', '-m', 'ours rename')
      const ours = await git(seed, 'rev-parse', 'HEAD')
      await git(seed, 'checkout', '--detach', base)
      await git(seed, 'mv', 'original-name.md', 'theirs-name.md')
      await git(seed, 'commit', '-m', 'peer rename')
      const incoming = await git(seed, 'rev-parse', 'HEAD')
      await git(
        seed,
        'push',
        bare,
        `${ours}:refs/heads/${branch}`,
        `${incoming}:refs/heads/rename-peer`,
      )
      return { branch, base, ours, incoming }
    },
    async retainedResolution(history, variant) {
      const oracle = await mkdtemp(join(root, 'resolution-oracle-'))
      try {
        await git(oracle, 'clone', '--no-hardlinks', '--no-checkout', bare, '.')
        await git(oracle, 'checkout', '--detach', history.ours)
        const replacements = []
        const select = async (path, side) => {
          const bytes = await gitBytes(oracle, 'show', `${side}:${path}`)
          const mode = (await git(oracle, 'ls-tree', side, '--', path)).split(' ')[0]
          replacements.push({ path, bytes, mode: Number.parseInt(mode, 8) })
        }
        let deleted
        switch (variant) {
          case 'mixed':
            deleted = ['deleted.md', 'shape-dir', 'shape-file']
            replacements.push({
              path: 'note.md',
              bytes: Buffer.from('edited resolution\n'),
              mode: 0o100644,
            })
            for (const path of [
              'conflict.bin',
              'absent.md',
              'shape-dir',
              'shape-file/base.md',
              'clean.md',
            ])
              await select(path, history.incoming)
            break
          case 'rename':
            deleted = ['ours-name.md', 'theirs-name.md']
            replacements.push({
              path: 'chosen-name.md',
              bytes: Buffer.from('chosen rename\n'),
              mode: 0o100644,
            })
            break
          case 'empty':
            deleted = [
              'ours-name.md',
              'theirs-name.md',
              'main.md',
              'selected.md',
              'assets/binary.bin',
              'run.sh',
            ]
            break
          default:
            throw new Error(`Unknown retained resolution: ${variant}`)
        }
        const apply = async (checkout) => {
          for (const path of deleted)
            await rm(join(checkout, path), { recursive: true, force: true })
          for (const { path, bytes, mode } of replacements) {
            const leaf = join(checkout, path)
            await mkdir(dirname(leaf), { recursive: true })
            await writeFile(leaf, bytes)
            await chmod(leaf, mode & 0o777)
          }
        }
        await apply(oracle)
        await git(oracle, 'add', '-A')
        const treeOID = await git(oracle, 'write-tree')
        const treeRecords = (await gitBytes(oracle, 'ls-tree', '-rz', treeOID))
          .toString()
          .split('\0')
          .filter(Boolean)
        const entries = Object.fromEntries(
          treeRecords.map((record) => {
            const [, mode, oid, path] = record.match(
              /^(100(?:644|755)) blob ([0-9a-f]{40})\t(.*)$/s,
            )
            return [path, { oid, mode: Number.parseInt(mode, 8) }]
          }),
        )
        const bytes = Object.fromEntries(
          await Promise.all(
            Object.keys(entries).map(async (path) => [path, await readFile(join(oracle, path))]),
          ),
        )
        return { apply, entries, treeOID, treeRecords, bytes }
      } finally {
        await rm(oracle, { recursive: true, force: true })
      }
    },
    async integrationHistory() {
      const branch = 'review/interruption'
      await git(seed, 'checkout', '-B', branch, selectedHead)
      await mkdir(join(seed, 'flip-dir/deep'), { recursive: true })
      await writeFile(join(seed, 'flip-dir/deep/old.md'), 'nested old bytes\n')
      await writeFile(join(seed, 'flip-file'), 'ancestor old bytes\n')
      await git(seed, 'add', '.')
      await git(seed, 'commit', '-m', 'interruption baseline')
      const base = await git(seed, 'rev-parse', 'HEAD')
      await rm(join(seed, 'flip-dir'), { recursive: true })
      await writeFile(join(seed, 'flip-dir'), 'nested directory became file\n')
      await rm(join(seed, 'flip-file'))
      await mkdir(join(seed, 'flip-file/deep'), { recursive: true })
      await writeFile(join(seed, 'flip-file/deep/new.md'), 'ancestor became nested file\n')
      await writeFile(join(seed, 'selected.md'), 'interrupted incoming text\n')
      await writeFile(join(seed, 'assets/binary.bin'), Buffer.from([255, 0, 19, 128, 10]))
      await chmod(join(seed, 'run.sh'), 0o644)
      await rm(join(seed, 'main.md'))
      await git(seed, 'add', '-A')
      await git(seed, 'commit', '-m', 'independent peer incoming changes')
      const tip = await git(seed, 'rev-parse', 'HEAD')
      await git(seed, 'push', bare, `HEAD:refs/heads/${branch}`)
      await git(bare, 'update-ref', `refs/heads/${branch}`, base)
      return { branch, base, tip }
    },
    username,
    password,
    selectedHead,
    protectedBranches,
    requests,
    endpoint,
    origin,
    get collectorConnections() {
      return collectorConnections
    },
    get collectorRequests() {
      return collectorRequests
    },
    get backendFailures() {
      return backendFailures
    },
    async close() {
      const owned = [...children]
      for (const response of stalledResponses) response.destroy()
      stalledResponses.clear()
      for (const socket of [...listenerSockets, ...collectorSockets]) socket.destroy()
      await Promise.all(
        [server, collector]
          .filter((item) => item.listening)
          .map(
            (item) =>
              new Promise((resolve, reject) =>
                item.close((error) => (error ? reject(error) : resolve())),
              ),
          ),
      )
      available = false
      for (const child of owned) {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
      const groupAlive = (child) => {
        try {
          process.kill(-child.pid, 0)
          return true
        } catch (error) {
          if (error.code === 'ESRCH') return false
          throw error
        }
      }
      if (owned.some(groupAlive)) {
        for (const child of owned) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (error) {
            if (error.code !== 'ESRCH') throw error
          }
        }
      }
      await Promise.all(
        owned.map(
          (child) =>
            new Promise((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve()
              child.once('close', resolve)
            }),
        ),
      )
      const drainDeadline = Date.now() + 1000
      while (owned.some(groupAlive) && Date.now() < drainDeadline)
        await new Promise((resolve) => setTimeout(resolve, 25))
      if (owned.some(groupAlive)) throw new Error('Managed Git backend process group did not drain')
      await rm(key, { force: true })
    },
  }
}
