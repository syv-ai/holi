import { randomBytes, createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { spawnSync } from 'node:child_process'
import { createOwnedProcesses } from './owned-processes.mjs'
import { connectUpgradeInspector } from './upgrade-inspector.mjs'

const probeSource = `const net=require('node:net');const {spawn}=require('node:child_process');const nonce=process.argv[2],port=Number(process.argv[3]),role=process.argv[4],grand=process.argv[5];const timeout=1500;function attempt(host,p){return new Promise(resolve=>{const s=net.connect({host,port:p});const t=setTimeout(()=>{s.destroy();resolve({allowed:false,code:'TIMEOUT'})},timeout);s.once('connect',()=>{clearTimeout(t);s.destroy();resolve({allowed:true})});s.once('error',e=>{clearTimeout(t);resolve({allowed:false,code:e.code})})})}async function receipt(denials){return new Promise((resolve,reject)=>{const s=net.connect(port,'127.0.0.1',()=>s.end(JSON.stringify({nonce,role,pid:process.pid,ppid:process.ppid,denials})));s.setTimeout(timeout,()=>{s.destroy();reject(new Error('receipt timeout'))});s.once('error',reject);s.once('close',resolve)})}async function main(){const denials=await Promise.all([attempt('127.0.0.1',port+1),attempt('192.0.2.1',80)]);if(denials.some(x=>x.allowed||!['EPERM','EACCES'].includes(x.code)))throw Error(JSON.stringify(denials));await receipt(denials);if(role==='child'){ const r=spawnSync(process.execPath,['-e',grand,nonce,String(port),'grandchild',''],{encoding:'utf8',timeout:5000,maxBuffer:16384,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});if(r.error||r.status!==0)throw Error('grandchild failed')}process.stdout.write(JSON.stringify({role,pid:process.pid,ppid:process.ppid,denials}))}main().catch(e=>{process.stderr.write(String(e));process.exitCode=2})`

function seatbeltProfile(ports) {
  const allowed = ports.map((port) => `(remote tcp "localhost:${port}")`).join(' ')
  const inbound = ports.map((port) => `(local tcp "localhost:${port}")`).join(' ')
  return `(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote unix-socket) ${allowed})\n(allow network-inbound ${inbound})\n`
}

export async function launchContainedProductionApp(options) {
  const { executable, appDir, fixtureEnv = {}, cwd = appDir, expectedEntry = join(appDir, 'out/main/index.js'), requestedBridgePort, rendererPort, signal, timeoutMs = 30_000, ownedProcesses = createOwnedProcesses({ signal }), evidence = async () => {}, connectInspector = connectUpgradeInspector } = options
  const ports = [requestedBridgePort, rendererPort]
  if (!executable || !appDir || ports.some((port) => !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('invalid launch options')
  if (process.platform !== 'darwin') throw new Error('contained production launch requires macOS')
  const actualEntry = realpathSync(resolve(appDir, 'out/main/index.js'))
  if (realpathSync(resolve(expectedEntry)) !== actualEntry) throw new Error('unexpected production entry')
  signal?.throwIfAborted()
  const inspectorPort = await reservePort()
  const probePort = await reservePort()
  const profile = Buffer.from(seatbeltProfile([inspectorPort, probePort, ...ports]))
  const profileHash = createHash('sha256').update(profile).digest('hex')
  const nonce = randomBytes(24).toString('hex')
  const receipt = createReceiptServer(probePort, nonce)
  await receipt.listening
  let app
  let inspector
  let resumed = false
  let failure
  try {
    const env = { ...fixtureEnv, HOLI_DEMO_BRIDGE_PORT: String(requestedBridgePort) }
    app = ownedProcesses.start('/usr/bin/sandbox-exec', ['-p', profile.toString('utf8'), executable, `--inspect-brk=127.0.0.1:${inspectorPort}`, '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${rendererPort}`, appDir], { cwd, env })
    inspector = await connectInspector(app, { signal, timeoutMs })
    if (realpathSync(inspector.frame.url) !== actualEntry) throw new Error('paused inspector frame is not production entry')
    const script = `const {spawnSync}=require('node:child_process');const r=spawnSync(process.execPath,['-e',${JSON.stringify(probeSource)},${JSON.stringify(nonce)},${probePort},'child',${JSON.stringify(probeSource)}],{encoding:'utf8',timeout:${Math.min(timeoutMs,10000)},maxBuffer:32768,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});if(r.error||r.status!==0)throw Error('probe subprocess failed');JSON.parse(r.stdout)`
    const probe = await inspector.evaluate(script)
    const observations = await receipt.wait(timeoutMs, signal)
    const byRole = new Map(observations.map((item) => [item.role, item]))
    const child = byRole.get('child')
    const grandchild = byRole.get('grandchild')
    if (!child || !grandchild || child.nonce !== nonce || grandchild.nonce !== nonce || grandchild.ppid !== child.pid || child.ppid !== app.child.pid || probe?.role !== 'child' || probe.pid !== child.pid || probe.ppid !== app.child.pid || [child, grandchild].some((item) => item.denials?.length !== 2 || item.denials.some((denial) => denial.allowed || !['EPERM', 'EACCES'].includes(denial.code))) || probe.denials?.some((item) => item.allowed || !['EPERM', 'EACCES'].includes(item.code))) throw new Error('containment proof invalid')
    const proof = { policy: profile.toString('base64'), policyHash: profileHash, nonce, observations, process: { pid: app.child.pid, entry: actualEntry }, probe }
    await evidence(proof)
    signal?.throwIfAborted()
    await inspector.resume()
    resumed = true
    return { app, inspector, policyHash: profileHash, proof, stop: () => ownedProcesses.stop(app) }
  } catch (error) {
    failure = error
  } finally {
    await receipt.close().catch((error) => { failure ??= error })
    if (!resumed && app) {
      try { await ownedProcesses.stop(app) } catch (error) { failure ??= error }
    }
    if (!resumed && inspector) {
      try { await inspector.close() } catch (error) { failure ??= error }
    }
  }
  throw failure
}

async function reservePort() {
  const server = createServer()
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return port
}

function createReceiptServer(port, nonce) {
  const receipts = []
  let resolveWait
  const server = createServer((socket) => {
    let body = ''
    socket.on('data', (chunk) => { body += chunk.toString(); if (body.length > 2048) socket.destroy() })
    socket.on('end', () => {
      try {
        const receipt = JSON.parse(body)
        if (receipt.nonce === nonce && Number.isInteger(receipt.pid) && Number.isInteger(receipt.ppid)) {
          receipts.push(receipt)
          resolveWait?.(receipts)
        }
      } catch {}
    })
  })
  const listening = new Promise((resolve, reject) => server.listen(port, '127.0.0.1', resolve).once('error', reject))
  return {
    listening,
    wait(timeoutMs, signal) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('containment probe timed out')), timeoutMs)
        const finish = (fn, value) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolveWait = null; fn(value) }
        const abort = () => finish(reject, new Error('containment probe aborted'))
        resolveWait = (value) => { if (value.length >= 2) finish(resolve, value) }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    },
    close() { return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) },
  }
}
