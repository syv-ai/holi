import { open, readFile, readdir, readlink, realpath, mkdir, lstat, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

async function processStat(directory) {
  const value = await readFile(`${directory}/stat`, 'utf8')
  const fields = value.slice(value.lastIndexOf(')') + 2).split(' ')
  return {
    state: fields[0],
    ppid: Number(fields[1]),
    group: Number(fields[2]),
    sid: Number(fields[3]),
    tty: Number(fields[4]),
    startTicks: fields[19],
  }
}

async function processRows(observe) {
  const entries = (await readdir('/proc')).filter((name) => /^[1-9]\d*$/.test(name))
  const rows = []
  for (const entry of entries) {
    try {
      const row = await observe(`/proc/${entry}`, Number(entry))
      if (row !== null) rows.push(row)
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error
    }
  }
  return rows.sort((a, b) => a.pid - b.pid)
}

export async function listNativeProcesses(
  { executable, script, config, configVariable, expectedCwd },
  { binding = false } = {},
) {
  return processRows(async (directory, pid) => {
    const before = await processStat(directory)
    const path = await readlink(`${directory}/exe`).catch((error) => {
      if (['EACCES', 'EPERM'].includes(error.code)) return null
      throw error
    })
    if (path !== executable && path !== `${executable} (deleted)`) return null
    const identity = { pid, ...before, executable: path }
    delete identity.state
    const command = (await readFile(`${directory}/cmdline`, 'utf8')).split('\0')
    if (command.at(-1) === '') command.pop()
    if (script && (command[0] !== executable || command[1] !== script)) return null
    if (binding) {
      const env = await readFile(`${directory}/environ`, 'utf8')
      for (const key of [
        'PI_CODING_AGENT_DIR',
        'HOLI_AGENT_SESSION',
        'HOLI_AGENT_VAULT_ROOT',
        'CODEX_HOME',
        ...(configVariable ? [configVariable] : []),
      ])
        identity[key] = env
          .split('\0')
          .find((item) => item.startsWith(`${key}=`))
          ?.slice(key.length + 1)
      identity.cwd = await readlink(`${directory}/cwd`)
      if (expectedCwd && identity.cwd !== expectedCwd) return null
      if (config && identity[configVariable] !== config) return null
      identity.networkNamespace = await readlink(`${directory}/ns/net`)
      identity.stdin = await readlink(`${directory}/fd/0`)
      if (configVariable === 'CLAUDE_CONFIG_DIR') identity.command = command[0]
      identity.args = command.slice(1)
      const sessionIndex = identity.args.indexOf('--session-id')
      identity.conversation = sessionIndex >= 0 ? identity.args[sessionIndex + 1] : undefined
    }
    const after = await processStat(directory)
    return before.startTicks === after.startTicks && !['Z', 'X'].includes(after.state)
      ? identity
      : null
  })
}

export async function listClaudeProcesses({ executable, config, cwd }, { binding = false } = {}) {
  return listNativeProcesses(
    { executable, config, configVariable: 'CLAUDE_CONFIG_DIR', expectedCwd: cwd },
    { binding },
  )
}

function claudeProcessRole(row) {
  const args = row.args ?? []
  const text = [row.command, ...args].join(' ')
  if (/(?:^| )attach /.test(text)) return 'attach'
  if (/bg-spare|bg-pty-host/.test(text)) return 'spare'
  if (/(?:^| )(?:daemon|supervisor)(?: |$)/.test(text)) return 'supervisor'
  if (/worker|agent/i.test(text) || row.stdin?.startsWith('/dev/pts/')) return 'worker'
  if (row.sid === row.pid && row.group === row.pid) return 'supervisor'
  return 'other'
}

export async function prepareClaudeProcessBinding({
  root,
  executable,
  profile,
  config,
  supervisorHome,
}) {
  if (process.platform !== 'linux') throw new Error('Claude process binding requires Linux')
  const ownedRoot = await realpath(root)
  const ownedExecutable = await realpath(executable)
  const ownedProfile = await realpath(profile)
  if (!ownedProfile.startsWith(`${ownedRoot}/`))
    throw new Error('Claude profile escaped its owned production root')
  if (!config) throw new Error('Claude expected config directory is required')
  const expectedConfig = resolve(config)
  if (!expectedConfig.startsWith(`${ownedProfile}/agent-config/`))
    throw new Error('Claude expected config escaped its owned production profile')
  const generations = new Map()
  const networkNamespace = await readlink('/proc/self/ns/net')
  const generationKey = ({ pid, startTicks }) => `${pid}:${startTicks}`
  const observe = (binding) =>
    listNativeProcesses(
      { executable: ownedExecutable, configVariable: 'CLAUDE_CONFIG_DIR' },
      { binding },
    )
  const list = async ({ binding = false } = {}) => {
    const rows = await observe(binding)
    if (!binding || generations.size === 0) return rows
    return rows.map((row) => {
      const owned = generations.get(generationKey(row))
      return owned && sameIdentity(row, owned) ? { ...owned } : row
    })
  }
  const eligible = (row) =>
    row.CLAUDE_CONFIG_DIR === expectedConfig &&
    row.cwd &&
    row.executable === ownedExecutable &&
    row.sid === row.pid &&
    row.group === row.pid &&
    row.stdin?.startsWith('/dev/pts/') &&
    row.networkNamespace
  const bind = async ({ ppid, cwd, pid, signal }) => {
    signal?.throwIfAborted()
    const expectedCwd = await realpath(cwd)
    if (!expectedCwd.startsWith(`${ownedRoot}/`))
      throw new Error('Claude workspace escaped its owned production root')
    const candidates = (await observe(true)).filter(
      (row) =>
        eligible(row) &&
        row.ppid === ppid &&
        row.cwd === expectedCwd &&
        (pid === undefined || row.pid === pid),
    )
    if (candidates.length !== 1) throw new Error('Claude process identity is ambiguous')
    const candidate = candidates[0]
    if (candidate.networkNamespace !== (await readlink('/proc/self/ns/net')))
      throw new Error('Claude process is outside its admitted network namespace')
    const config = candidate.CLAUDE_CONFIG_DIR
    if (config !== expectedConfig) throw new Error('Claude config does not match expected alpha')
    const configInfo = await lstat(config)
    if (
      !configInfo.isDirectory() ||
      configInfo.isSymbolicLink() ||
      (await realpath(config)) !== config ||
      configInfo.uid !== process.getuid()
    )
      throw new Error('Claude config is not an owned directory')
    const fresh = (await observe(true)).filter((row) => row.pid === candidate.pid)
    if (fresh.length !== 1 || !sameIdentity(candidate, fresh[0]))
      throw new Error('Claude process identity changed')
    generations.set(generationKey(candidate), { ...candidate })
    return { ...candidate }
  }
  const verifyLoginSocket = async (identity, socket) => {
    if (!identity || !socket || !Number.isInteger(socket.localPort) || !Number.isInteger(socket.remotePort))
      throw new Error('Claude login socket identity is unavailable')
    const pinned = generations.get(generationKey(identity))
    if (!pinned || !sameIdentity(identity, pinned) || !identity.args?.includes('/login'))
      throw new Error('Claude login process is not the pinned generation')
    if (
      socket.localAddress !== '127.0.0.1' &&
      socket.localAddress !== '::1' &&
      socket.localAddress !== '::ffff:127.0.0.1'
    )
      throw new Error('Claude login socket is not loopback')
    if ((await readlink(`/proc/${identity.pid}/ns/net`)) !== networkNamespace)
      throw new Error('Claude login process changed network namespace')
    const table = socket.localAddress === '::1' ? '/proc/net/tcp6' : '/proc/net/tcp'
    const rows = (await readFile(table, 'utf8')).trim().split('\n').slice(1)
    const hexAddress = (address) => {
      if (address === '::1') return '00000000000000000000000001000000'
      return address.split('.').map((part) => Number(part).toString(16).padStart(2, '0')).reverse().join('').toUpperCase()
    }
    const endpoint = (address, port) => `${hexAddress(address)}:${port.toString(16).padStart(4, '0').toUpperCase()}`
    const clientLocal = endpoint(socket.remoteAddress, socket.remotePort)
    const clientPeer = endpoint(socket.localAddress, socket.localPort)
    const matching = rows.map((line) => line.trim().split(/\s+/)).filter((fields) => fields[1] === clientLocal && fields[2] === clientPeer && fields[3] === '01')
    if (matching.length !== 1) throw new Error('Claude login socket tuple is absent or ambiguous')
    const inode = matching[0][9]
    const descriptors = await readdir(`/proc/${identity.pid}/fd`)
    const owned = await Promise.all(descriptors.map(async (descriptor) => {
      try {
        return (await readlink(`/proc/${identity.pid}/fd/${descriptor}`)) === `socket:[${inode}]`
      } catch {
        return false
      }
    }))
    const fresh = (await observe(true)).find((row) => row.pid === identity.pid)
    if (!owned.some(Boolean) || !fresh || !sameIdentity(identity, fresh))
      throw new Error('Claude login socket is not owned by its pinned process')
    return true
  }
  const ownedGenerations = () => [...generations.values()].map((row) => ({ ...row }))
  const background = async ({ signal } = {}) => {
    signal?.throwIfAborted()
    const rows = await observe(true)
    signal?.throwIfAborted()
    const scoped = rows.filter(
      (row) =>
        row.CLAUDE_CONFIG_DIR === expectedConfig &&
        row.executable === ownedExecutable &&
        row.networkNamespace === networkNamespace,
    )
    const owned = scoped.filter(
      (row) =>
        row.cwd.startsWith(ownedRoot + '/') ||
        (supervisorHome &&
          row.cwd === supervisorHome &&
          row.args[0] === 'daemon' &&
          row.args[1] === 'run') ||
        generations.has(generationKey(row)),
    )
    for (const supervisor of owned.filter((row) => claudeProcessRole(row) === 'supervisor')) {
      for (const host of scoped.filter(
        (row) =>
          row.ppid === supervisor.pid &&
          row.args[0] === '--bg-pty-host' &&
          row.args.includes(ownedExecutable),
      )) {
        owned.push(host)
        owned.push(
          ...scoped.filter(
            (row) =>
              row.ppid === host.pid &&
              row.args[0] === '--bg-spare' &&
              host.args.includes(row.args[1]),
          ),
        )
      }
    }
    for (const row of owned) generations.set(generationKey(row), { ...row })
    return scoped
      .filter((row) => generations.has(generationKey(row)))
      .map((row) => ({
        pid: row.pid,
        ppid: row.ppid,
        startTicks: row.startTicks,
        args: row.args ?? [],
        cwd: row.cwd,
        role: claudeProcessRole(row),
      }))
  }
  const drainBackground = async () => {
    const deadline = Date.now() + 5000
    for (;;) {
      const rows = await background()
      if (!rows.length) return
      for (const row of rows.sort((a, b) => a.pid - b.pid)) {
        const current = (await observe(true)).find(({ pid }) => pid === row.pid)
        if (!current || current.startTicks !== row.startTicks) continue
        if (
          current.CLAUDE_CONFIG_DIR !== expectedConfig ||
          current.executable !== ownedExecutable ||
          current.cwd !== row.cwd ||
          current.networkNamespace !== networkNamespace
        )
          continue
        try {
          process.kill(row.pid, Date.now() >= deadline - 1500 ? 'SIGKILL' : 'SIGTERM')
        } catch (error) {
          if (error.code !== 'ESRCH') throw error
        }
      }
      if (Date.now() >= deadline) throw new Error('Claude background processes did not drain')
      await delay(50)
    }
  }
  return { list, bind, verifyLoginSocket, ownedGenerations, background, drainBackground }
}

export async function listPidNamespace(namespace) {
  return processRows(async (directory) => {
    const link = await readlink(`${directory}/ns/pid`).catch((error) => {
      if (['EACCES', 'EPERM'].includes(error.code)) return null
      throw error
    })
    return link === namespace ? { pid: Number(directory.slice('/proc/'.length)) } : null
  })
}

export async function listPtySession(pid) {
  return processRows(async (directory, member) => {
    const { sid, startTicks } = await processStat(directory)
    return sid === pid ? { pid: member, startTicks } : null
  })
}

const REPORT_LIMIT = 8 * 1024 * 1024
const REPORT_TIMEOUT = 10_000
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function preparePiProcessBinding({ root, executable, script, config, mode = 'pty' }) {
  if (process.platform !== 'linux') throw new Error('Pi process binding requires Linux')
  const version = process.versions.node.split('.').map(Number)
  if (
    !(version[0] >= 23 ? version[0] > 23 || version[1] >= 3 : version[0] === 22 && version[1] >= 13)
  )
    throw new Error('Pi process binding requires Node 22.13 or Node 23.3+')
  const rootInfo = await lstat(root)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    rootInfo.uid !== process.getuid() ||
    rootInfo.mode & 0o077
  )
    throw new Error('Pi runtime root must be an owned private directory')
  const ownedRoot = await realpath(root)
  const ownedExecutable = await realpath(executable)
  if (ownedExecutable !== (await realpath(process.execPath)))
    throw new Error('Pi executable must be this Node runtime')
  const ownedScript = await realpath(script)
  const configInfo = await lstat(config)
  if (
    !configInfo.isDirectory() ||
    configInfo.isSymbolicLink() ||
    configInfo.uid !== process.getuid() ||
    configInfo.mode & 0o077
  )
    throw new Error('Pi config must be an owned private directory')
  const ownedConfig = await realpath(config)
  const reportDirectory = join(ownedRoot, `.pi-report-${randomUUID()}`)
  await mkdir(reportDirectory, { mode: 0o700 })
  const reportFilename = 'report.json'
  const nodeArgs = [
    '--report-on-signal',
    '--report-signal=SIGUSR2',
    '--report-exclude-env',
    `--report-directory=${reportDirectory}`,
    `--report-filename=${reportFilename}`,
  ]
  const reportPath = join(reportDirectory, reportFilename)
  let original
  let sent = false
  let requested
  const list = async ({ binding: verified = false } = {}) => {
    const rows = await processRows((dir, pid) =>
      observeCandidate(dir, pid, { ownedExecutable, ownedConfig }),
    )
    if (verified && !original) throw new Error('Pi startup identity has not been verified')
    return rows.map((row) => {
      if (
        verified &&
        original &&
        row.pid === original.pid &&
        row.startTicks === original.startTicks
      )
        return {
          ...row,
          args: original.args,
          conversation: original.conversation,
          script: original.script,
          proof: original.proof,
        }
      return { ...row, args: undefined, conversation: undefined }
    })
  }
  const bind = async ({ ppid, cwd, conversation, signal }) => {
    signal.throwIfAborted()
    if (mode === 'pty' && !uuidPattern.test(conversation))
      throw new Error('Invalid Pi conversation id')
    if (mode === 'rpc' && conversation !== undefined)
      throw new Error('Pi RPC binding does not accept a preset conversation id')
    const expectedCwd = await realpath(cwd)
    if (
      original &&
      original.ppid === ppid &&
      original.cwd === expectedCwd &&
      original.conversation === conversation
    ) {
      const current = await observeCandidate(`/proc/${original.pid}`, original.pid, {
        ownedExecutable,
        ownedConfig,
        expectedCwd,
      }).catch((error) => {
        if (['ENOENT', 'ESRCH'].includes(error.code)) return null
        throw error
      })
      if (current && sameIdentity(current, original)) return { ...original }
      if (current) throw new Error('Pi previously bound generation identity changed')
    }
    if (original && !sameIdentity(requested, original))
      throw new Error('Pi previous generation identity was not retained')
    if (original) {
      const previous = await observeCandidate(`/proc/${original.pid}`, original.pid, {
        ownedExecutable,
        ownedConfig,
      }).catch((error) => {
        if (['ENOENT', 'ESRCH'].includes(error.code)) return null
        throw error
      })
      if (previous) throw new Error('Pi previous generation pid is still present')
      if ((await listPtySession(original.sid)).length)
        throw new Error('Pi previous PTY session has not drained')
      const info = await lstat(reportPath)
      if (
        info.isSymbolicLink() ||
        !info.isFile() ||
        info.uid !== process.getuid() ||
        info.nlink !== 1 ||
        info.size > REPORT_LIMIT
      )
        throw new Error('Unsafe Pi diagnostic report')
      const report = await open(reportPath, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const current = await report.stat()
        if (
          !current.isFile() ||
          current.uid !== process.getuid() ||
          current.nlink !== 1 ||
          current.ino !== info.ino ||
          current.dev !== info.dev ||
          current.size > REPORT_LIMIT
        )
          throw new Error('Unsafe Pi diagnostic report')
      } finally {
        await report.close()
      }
      await unlink(reportPath)
      original = undefined
      requested = undefined
      sent = false
    }
    if (!sent) {
      try {
        await lstat(reportPath)
        throw new Error('Stale Pi diagnostic report')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    const options = { ownedExecutable, ownedConfig, expectedCwd }
    const candidates = await processRows((dir, pid) => observeCandidate(dir, pid, options))
    if (candidates.length !== 1) throw new Error('Pi process identity is ambiguous')
    const candidate = candidates[0]
    if (
      candidate.ppid !== ppid ||
      candidate.sid !== candidate.pid ||
      candidate.group !== candidate.pid ||
      (mode === 'pty'
        ? !candidate.stdin?.startsWith('/dev/pts/')
        : mode === 'rpc'
          ? !/^socket:\[\d+\]$/.test(candidate.stdin) || candidate.tty !== 0
          : true) ||
      candidate.networkNamespace !== (await readlink('/proc/self/ns/net'))
    )
      throw new Error('Pi process is not an eligible app child')
    const fresh = await observeCandidate(`/proc/${candidate.pid}`, candidate.pid, options)
    if (!fresh || !sameIdentity(candidate, fresh)) throw new Error('Pi process identity changed')
    signal.throwIfAborted()
    if (sent && !sameIdentity(requested, candidate)) throw new Error('Pi report target changed')
    if (!sent) {
      requested = candidate
      process.kill(candidate.pid, 'SIGUSR2')
      sent = true
    }
    const deadline = Date.now() + REPORT_TIMEOUT
    let report
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      try {
        const info = await lstat(reportPath)
        if (
          info.isSymbolicLink() ||
          !info.isFile() ||
          info.uid !== process.getuid() ||
          info.nlink !== 1 ||
          info.size > REPORT_LIMIT
        )
          throw new Error('Unsafe Pi diagnostic report')
        const file = await open(reportPath, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const fdInfo = await file.stat()
          if (
            !fdInfo.isFile() ||
            fdInfo.uid !== process.getuid() ||
            fdInfo.nlink !== 1 ||
            fdInfo.ino !== info.ino ||
            fdInfo.dev !== info.dev ||
            fdInfo.size > REPORT_LIMIT
          )
            throw new Error('Unsafe Pi diagnostic report')
          const chunks = []
          let size = 0
          while (size <= REPORT_LIMIT) {
            const chunk = Buffer.alloc(Math.min(65536, REPORT_LIMIT + 1 - size))
            const { bytesRead } = await file.read(chunk, 0, chunk.length, size)
            if (!bytesRead) break
            chunks.push(chunk.subarray(0, bytesRead))
            size += bytesRead
          }
          const afterInfo = await file.stat()
          if (
            size > REPORT_LIMIT ||
            afterInfo.size > REPORT_LIMIT ||
            afterInfo.size < size ||
            afterInfo.ino !== info.ino ||
            afterInfo.nlink !== 1
          )
            throw new Error('Unsafe Pi diagnostic report')
          if (afterInfo.size > size)
            throw Object.assign(new Error('Pi diagnostic report still growing'), { code: 'EAGAIN' })
          report = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } finally {
          await file.close()
        }
        break
      } catch (error) {
        if (error.message === 'Unsafe Pi diagnostic report') throw error
        if (!['ENOENT', 'EAGAIN', 'SyntaxError'].includes(error.code ?? error.name)) throw error
        await delay(25, undefined, { signal })
      }
    }
    if (!report) throw new Error('Pi diagnostic report timed out')
    const header = report.header
    const args = header?.commandLine
    const expected = [ownedExecutable, ...nodeArgs, ownedScript]
    if (
      header?.event !== 'SIGUSR2' ||
      header?.trigger !== 'Signal' ||
      header.processId !== candidate.pid ||
      header.cwd !== expectedCwd ||
      !Array.isArray(args)
    )
      throw new Error('Pi diagnostic identity did not verify')
    if (args.length < expected.length + 2 || expected.some((arg, index) => args[index] !== arg))
      throw new Error('Pi diagnostic command did not verify')
    const sessionAt = args.indexOf('--session-id', expected.length)
    if (
      mode === 'rpc' &&
      (args[expected.length] !== '--mode' ||
        args[expected.length + 1] !== 'rpc' ||
        args.includes('--session-id') ||
        args.includes('--preset-ignored-fixture') ||
        ![
          '--no-tools',
          '--no-extensions',
          '--no-skills',
          '--no-prompt-templates',
          '--no-context-files',
          '--no-mcp',
          '--no-approve',
        ].every((flag) => args.includes(flag)))
    )
      throw new Error('Pi RPC mode did not verify')
    if (
      mode === 'pty' &&
      (args.includes('--mode') ||
        sessionAt < 0 ||
        args[sessionAt + 1] !== conversation ||
        args.filter((arg) => arg === '--session-id').length !== 1)
    )
      throw new Error('Pi conversation did not verify')
    if (report.environmentVariables !== undefined) throw new Error('Pi report contains environment')
    const after = await observeCandidate(`/proc/${candidate.pid}`, candidate.pid, options)
    if (!after || !sameIdentity(candidate, after))
      throw new Error('Pi process disappeared or changed')
    original = {
      ...after,
      args: args.slice(expected.length),
      conversation,
      script: ownedScript,
      proof: 'node-signal-report',
    }
    return { ...original }
  }
  return { nodeArgs, bind, list }
}

async function observeCandidate(directory, pid, { ownedExecutable, ownedConfig, expectedCwd }) {
  const before = await processStat(directory)
  const executable = await readlink(`${directory}/exe`).catch(() => null)
  if (executable !== ownedExecutable || before.state === 'Z' || before.state === 'X') return null
  const cwd = await readlink(`${directory}/cwd`)
  if (expectedCwd && cwd !== expectedCwd) return null
  const networkNamespace = await readlink(`${directory}/ns/net`)
  const stdin = await readlink(`${directory}/fd/0`).catch(() => null)
  const env = (await readFile(`${directory}/environ`, 'utf8')).split('\0')
  if (!env.includes(`PI_CODING_AGENT_DIR=${ownedConfig}`)) return null
  const after = await processStat(directory)
  if (
    ['Z', 'X'].includes(after.state) ||
    !['ppid', 'group', 'sid', 'tty', 'startTicks'].every((key) => before[key] === after[key])
  )
    return null
  return {
    pid,
    ppid: before.ppid,
    sid: before.sid,
    group: before.group,
    tty: before.tty,
    startTicks: before.startTicks,
    executable,
    cwd,
    networkNamespace,
    stdin,
    PI_CODING_AGENT_DIR: ownedConfig,
  }
}

function sameIdentity(a, b) {
  return [
    'pid',
    'ppid',
    'sid',
    'group',
    'tty',
    'startTicks',
    'executable',
    'cwd',
    'networkNamespace',
    'stdin',
    'CLAUDE_CONFIG_DIR',
  ].every((key) => a[key] === b[key])
}
