import { randomBytes, createHash } from 'node:crypto'
import { readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { createOwnedProcesses } from './owned-processes.mjs'
import { connectUpgradeInspector } from './upgrade-inspector.mjs'

const probeSource = `const net=require('node:net');const {spawnSync}=require('node:child_process');const nonce=process.argv[1],port=Number(process.argv[2]),role=process.argv[3],source=process.argv[4],excluded=Number(process.argv[5]);const timeout=1500;let denials=[];function attempt(host,p){return new Promise(resolve=>{const s=net.connect({host,port:p});const t=setTimeout(()=>{s.destroy();resolve({host,port:p,allowed:false,code:'TIMEOUT'})},timeout);s.once('connect',()=>{clearTimeout(t);s.destroy();resolve({host,port:p,allowed:true})});s.once('error',e=>{clearTimeout(t);resolve({host,port:p,allowed:false,code:e.code})})})}async function main(){denials=await Promise.all([attempt('127.0.0.1',excluded),attempt('192.0.2.1',80)]);if(denials.some(x=>x.allowed||!['EPERM','EACCES'].includes(x.code)))throw Error('network denial proof failed');const request=JSON.stringify({nonce,role,pid:process.pid,ppid:process.ppid,denials});const response=await new Promise((resolve,reject)=>{const s=net.connect(port,'127.0.0.1',()=>s.end(request));let body='';s.on('data',x=>{body+=x;if(body.length>2048)s.destroy()});s.setTimeout(timeout,()=>{s.destroy();reject(Error('receipt timeout'))});s.once('error',reject);s.once('end',()=>resolve(body))});const receipt=JSON.parse(response);if(receipt.nonce!==nonce||receipt.role!==role||receipt.pid!==process.pid||receipt.ppid!==process.ppid||JSON.stringify(receipt.denials)!==JSON.stringify(denials))throw Error('receipt correlation failed');let grandchild;if(role==='child'){const r=spawnSync(process.execPath,['-e',source,nonce,String(port),'grandchild','',String(excluded)],{encoding:'utf8',timeout:5000,maxBuffer:32768,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});if(r.error||r.status!==0)throw Object.assign(Error('grandchild failed'),{code:r.error?.code,status:r.status});grandchild=JSON.parse(r.stdout)}process.stdout.write(JSON.stringify({role,pid:process.pid,ppid:process.ppid,denials,grandchild}))}main().catch(e=>{process.stderr.write(JSON.stringify({nonce,role,denials,code:typeof e.code==='string'?e.code.slice(0,80):null,status:Number.isInteger(e.status)?e.status:null}).slice(0,2048));process.exitCode=2})`

function seatbeltProfile(ports) {
  const allowed = ports.map((port) => `(remote tcp "localhost:${port}")`).join(' ')
  const inbound = ports.map((port) => `(local tcp "localhost:${port}")`).join(' ')
  return `(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote unix-socket) ${allowed})\n(allow network-inbound ${inbound})\n`
}

export async function launchContainedProductionApp(options) {
  const {
    executable,
    additionalAllowedPorts = [],
    terminalDomRendering = false,
    appDir,
    fixtureEnv = {},
    cwd = appDir,
    expectedEntry = join(appDir, 'out/main/index.js'),
    requestedBridgePort,
    rendererPort,
    signal,
    timeoutMs = 30_000,
    ownedProcesses = createOwnedProcesses({ signal }),
    evidence = async () => {},
    connectInspector = connectUpgradeInspector,
  } = options
  const ports = [requestedBridgePort, rendererPort]
  if (
    !Array.isArray(additionalAllowedPorts) ||
    additionalAllowedPorts.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) ||
    !executable ||
    !appDir ||
    ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535) ||
    new Set([...ports, ...additionalAllowedPorts]).size !==
      ports.length + additionalAllowedPorts.length
  )
    throw new Error('invalid launch options')
  const fixtureProfile = fixtureEnv.HOLI_DEMO_PROFILE
  if (
    typeof fixtureProfile !== 'string' ||
    !isAbsolute(fixtureProfile) ||
    fixtureProfile.includes('\0')
  )
    throw new Error('HOLI_DEMO_PROFILE must be an existing absolute directory')
  let userDataDir
  try {
    userDataDir = realpathSync(fixtureProfile)
    if (!statSync(userDataDir).isDirectory()) throw new Error('not a directory')
  } catch {
    throw new Error('HOLI_DEMO_PROFILE must be an existing absolute directory')
  }
  if (!['darwin', 'linux'].includes(process.platform))
    throw new Error('contained production launch requires macOS or Linux')
  const linuxPolicy =
    process.platform === 'linux' ? realpathSync(options.linuxPolicyExecutable) : null
  const actualEntry = realpathSync(resolve(appDir, 'out/main/index.js'))
  if (realpathSync(resolve(expectedEntry)) !== actualEntry)
    throw new Error('unexpected production entry')
  const resolvedExecutable = realpathSync(executable)
  signal?.throwIfAborted()
  const reserved = new Set([...ports, ...additionalAllowedPorts])
  const reserveUniquePort = async () => {
    let port
    do {
      port = await reservePort()
    } while (reserved.has(port))
    reserved.add(port)
    return port
  }
  const inspectorPort = await reserveUniquePort()
  const probePort = await reserveUniquePort()
  const excludedPort = await reserveUniquePort()
  const allowedPorts = [inspectorPort, probePort, ...ports, ...additionalAllowedPorts]
  const profile = Buffer.from(
    linuxPolicy
      ? JSON.stringify({
          kind: 'landlock-network-namespace',
          ports: allowedPorts,
          executableHash: createHash('sha256').update(readFileSync(linuxPolicy)).digest('hex'),
          networkNamespace: readlinkSync('/proc/self/ns/net'),
          pidNamespace: readlinkSync('/proc/self/ns/pid'),
        })
      : seatbeltProfile(allowedPorts),
  )
  const profileHash = createHash('sha256').update(profile).digest('hex')
  const nonce = randomBytes(24).toString('hex')
  const receipt = createReceiptServer(probePort, nonce)
  await receipt.listening
  let app
  let inspector
  let resumed = false
  let failure
  const cleanupErrors = []
  const outputLimit = 32768
  const output = { stdout: { tail: '', truncated: false }, stderr: { tail: '', truncated: false } }
  const captureOutput = () => ({
    limit: outputLimit,
    unit: 'characters',
    stdout: { ...output.stdout },
    stderr: { ...output.stderr },
  })
  try {
    const env = {
      ...fixtureEnv,
      HOLI_DEMO_PROFILE: userDataDir,
      HOLI_DEMO_BRIDGE_PORT: String(requestedBridgePort),
    }
    app = ownedProcesses.start(
      linuxPolicy ?? '/usr/bin/sandbox-exec',
      [
        ...(linuxPolicy ? [allowedPorts.join(',')] : ['-p', profile.toString('utf8')]),
        resolvedExecutable,
        `--user-data-dir=${userDataDir}`,
        `--inspect-brk=127.0.0.1:${inspectorPort}`,
        '--remote-debugging-address=127.0.0.1',
        `--remote-debugging-port=${rendererPort}`,
        ...(terminalDomRendering ? ['--disable-webgl'] : []),
        appDir,
      ],
      { cwd, env, outputLimit },
    )
    for (const name of ['stdout', 'stderr']) {
      const stream = app.child[name]
      const capture = (chunk) => {
        const value = output[name]
        value.tail += chunk.toString()
        if (value.tail.length > outputLimit) {
          value.tail = value.tail.slice(-outputLimit)
          value.truncated = true
        }
      }
      stream.on('data', capture)
      stream.once('close', () => stream.removeListener('data', capture))
    }
    inspector = await connectInspector(app, { signal, timeoutMs })
    signal?.throwIfAborted()
    const expectedFileURL = pathToFileURL(actualEntry).href
    const matchesEntry = () =>
      inspector.frame.url === expectedFileURL &&
      realpathSync(fileURLToPath(inspector.frame.url)) === actualEntry
    let bootstrap
    if (!matchesEntry()) {
      const macOS = dirname(resolvedExecutable)
      const contents = dirname(macOS)
      if (
        process.platform === 'darwin'
          ? basename(resolvedExecutable) !== 'Electron' ||
            basename(macOS) !== 'MacOS' ||
            basename(contents) !== 'Contents'
          : basename(resolvedExecutable) !== 'electron'
      )
        throw new Error(
          'paused inspector frame is not production entry or owned Electron bootstrap',
        )
      const asar = realpathSync(
        process.platform === 'linux'
          ? join(macOS, 'resources/default_app.asar')
          : join(contents, 'Resources/default_app.asar'),
      )
      const bootstrapURL = pathToFileURL(join(asar, 'main.js')).href
      if (inspector.frame.url !== bootstrapURL || !statSync(asar).isFile())
        throw new Error(
          'paused inspector frame is not production entry or owned Electron bootstrap',
        )
      const policy = {
        executable: resolvedExecutable,
        entry: bootstrapURL,
        asar,
        transition: 'descendant-proof-before-bootstrap;production-breakpoint-before-resume',
      }
      bootstrap = {
        ...policy,
        policyHash: createHash('sha256').update(JSON.stringify(policy)).digest('hex'),
        asarHash: createHash('sha256').update(readFileSync(asar)).digest('hex'),
      }
    }
    const fixtureRequire = bootstrap
      ? `Module.createRequire(${JSON.stringify(bootstrap.entry)})`
      : 'require'
    const script = `const {spawnSync}=${fixtureRequire}('node:child_process');const r=spawnSync(process.execPath,['-e',${JSON.stringify(probeSource)},${JSON.stringify(nonce)},${probePort},'child',${JSON.stringify(probeSource)},${excludedPort}],{encoding:'utf8',timeout:${Math.min(timeoutMs, 10000)},maxBuffer:32768,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});if(r.error||r.status!==0||r.stdout.length>32768){({probeFailure:{status:r.status,errorCode:r.error?.code??null,diagnostics:(r.stderr??'').slice(0,2048)}})}else{JSON.parse(r.stdout)}`
    const probe = await inspector.evaluate(script)
    if (probe?.probeFailure) {
      const failed = probe.probeFailure
      let diagnostics = null
      try {
        const reported = JSON.parse(failed.diagnostics)
        if (reported.nonce === nonce && reported.role === 'child') {
          diagnostics = {
            nonce,
            role: reported.role,
            code: typeof reported.code === 'string' ? reported.code.slice(0, 80) : null,
            status: Number.isInteger(reported.status) ? reported.status : null,
            denials: Array.isArray(reported.denials)
              ? reported.denials.slice(0, 2).map((item) => ({
                  host: ['127.0.0.1', '192.0.2.1'].includes(item.host) ? item.host : null,
                  code: typeof item.code === 'string' ? item.code.slice(0, 80) : null,
                  allowed: item.allowed === true,
                }))
              : [],
          }
        }
      } catch {}
      throw Object.assign(new Error('probe subprocess failed'), {
        details: {
          probe: {
            status: Number.isInteger(failed.status) ? failed.status : null,
            errorCode: typeof failed.errorCode === 'string' ? failed.errorCode.slice(0, 80) : null,
            diagnostics,
          },
        },
      })
    }
    const validDenials = (item) =>
      Array.isArray(item) &&
      item.length === 2 &&
      [
        item.some(
          (denial) =>
            denial.host === '127.0.0.1' &&
            denial.port === excludedPort &&
            denial.allowed === false &&
            ['EPERM', 'EACCES'].includes(denial.code),
        ),
        item.some(
          (denial) =>
            denial.host === '192.0.2.1' &&
            denial.port === 80 &&
            denial.allowed === false &&
            ['EPERM', 'EACCES'].includes(denial.code),
        ),
      ].every(Boolean) &&
      new Set(item.map((denial) => `${denial.host}:${denial.port}`)).size === 2
    if (
      probe?.role !== 'child' ||
      !Number.isSafeInteger(app.child.pid) ||
      app.child.pid <= 0 ||
      !Number.isSafeInteger(probe.pid) ||
      probe.pid <= 0 ||
      !Number.isSafeInteger(probe.ppid) ||
      probe.ppid !== app.child.pid ||
      !validDenials(probe.denials) ||
      probe.grandchild?.role !== 'grandchild' ||
      !Number.isSafeInteger(probe.grandchild.pid) ||
      probe.grandchild.pid <= 0 ||
      !Number.isSafeInteger(probe.grandchild.ppid) ||
      probe.grandchild.ppid !== probe.pid ||
      new Set([app.child.pid, probe.pid, probe.grandchild.pid]).size !== 3 ||
      !validDenials(probe.grandchild.denials)
    )
      throw new Error('containment proof invalid')
    const observations = await receipt.wait(timeoutMs, signal)
    const child = observations.find((item) => item.role === 'child')
    const grandchild = observations.find((item) => item.role === 'grandchild')
    if (
      !child ||
      !grandchild ||
      child.nonce !== nonce ||
      grandchild.nonce !== nonce ||
      grandchild.ppid !== child.pid ||
      child.ppid !== app.child.pid ||
      probe?.role !== 'child' ||
      probe.pid !== child.pid ||
      probe.ppid !== app.child.pid ||
      !validDenials(child.denials) ||
      !validDenials(grandchild.denials) ||
      !validDenials(probe.denials) ||
      probe.grandchild?.pid !== grandchild.pid ||
      JSON.stringify(probe.denials) !== JSON.stringify(child.denials) ||
      JSON.stringify(probe.grandchild.denials) !== JSON.stringify(grandchild.denials)
    )
      throw new Error('containment proof invalid')
    let proof = {
      phase: bootstrap ? 'paused-bootstrap' : 'paused-production',
      expectedEntry: actualEntry,
      ...(bootstrap ? { bootstrap } : { verifiedEntry: actualEntry }),
      policy: profile.toString('base64'),
      policyHash: profileHash,
      nonce,
      observations,
      process: { pid: app.child.pid, entry: bootstrap ? bootstrap.entry : actualEntry },
      probe,
    }
    await evidence(proof)
    signal?.throwIfAborted()
    if (bootstrap) {
      await inspector.moveToEntry(expectedFileURL)
      signal?.throwIfAborted()
      if (!matchesEntry()) throw new Error('paused inspector frame is not production entry')
      proof = {
        ...proof,
        phase: 'paused-production',
        verifiedEntry: actualEntry,
        process: { pid: app.child.pid, entry: actualEntry },
      }
      await evidence(proof)
      signal?.throwIfAborted()
    }
    await inspector.resume()
    resumed = true
    return {
      app,
      inspector,
      policyHash: profileHash,
      proof,
      output: captureOutput,
      stop: () => ownedProcesses.stop(app),
    }
  } catch (error) {
    failure = error
  } finally {
    await receipt.close().catch((error) => cleanupErrors.push(error))
    if (!resumed && app) {
      try {
        await ownedProcesses.stop(app)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    if (!resumed && inspector && (!app || !cleanupErrors.length)) {
      try {
        await inspector.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  }
  if (failure) {
    Object.defineProperty(failure, 'applicationOutput', { get: captureOutput })
    if (cleanupErrors.length) failure.cleanupErrors = cleanupErrors
    throw failure
  }
  throw Object.assign(new Error('contained launch failed'), { cleanupErrors })
}

async function reservePort() {
  const server = createServer()
  await new Promise((resolve, reject) =>
    server.listen(0, '127.0.0.1', resolve).once('error', reject),
  )
  const { port } = server.address()
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

function createReceiptServer(port, nonce) {
  const receipts = []
  let resolveWait
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
    let body = ''
    socket.on('data', (chunk) => {
      body += chunk.toString()
      if (body.length > 2048) socket.destroy()
    })
    socket.on('end', () => {
      try {
        const receipt = JSON.parse(body)
        if (
          receipt.nonce === nonce &&
          Number.isInteger(receipt.pid) &&
          Number.isInteger(receipt.ppid) &&
          receipts.length < 2
        ) {
          receipts.push(receipt)
          socket.end(
            JSON.stringify({
              nonce,
              role: receipt.role,
              pid: receipt.pid,
              ppid: receipt.ppid,
              denials: receipt.denials,
            }),
          )
          resolveWait?.(receipts)
        }
      } catch {
        socket.destroy()
      }
    })
  })
  const listening = new Promise((resolve, reject) =>
    server.listen(port, '127.0.0.1', resolve).once('error', reject),
  )
  return {
    listening,
    wait(timeoutMs, signal) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => finish(reject, new Error('containment probe timed out')),
          timeoutMs,
        )
        const finish = (fn, value) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          resolveWait = null
          fn(value)
        }
        const abort = () => finish(reject, new Error('containment probe aborted'))
        resolveWait = (value) => {
          if (value.length >= 2) finish(resolve, value)
        }
        if (receipts.length >= 2) finish(resolve, receipts)
        else if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    },
    close() {
      for (const socket of sockets) socket.destroy()
      return new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}
