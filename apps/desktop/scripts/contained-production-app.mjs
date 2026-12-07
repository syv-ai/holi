import { randomBytes, createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { createOwnedProcesses } from './owned-processes.mjs'
import { connectUpgradeInspector } from './upgrade-inspector.mjs'

const probeSource = `const net=require('node:net'); const {spawn}=require('node:child_process'); const nonce=process.argv[2]; const port=Number(process.argv[3]); const role=process.argv[4]; const socket=net.connect(port,'127.0.0.1',()=>socket.end(JSON.stringify({nonce,role,pid:process.pid,ppid:process.ppid}))); socket.on('error',e=>{process.stderr.write(e.code||e.message);process.exit(2)}); if(role==='child'){const c=spawn(process.execPath,['-e',process.argv[5],nonce,String(port),'grandchild'],{stdio:'ignore'});c.unref()}`

function seatbeltProfile(ports) {
  const loopback = ports.map((port) => `(remote tcp "localhost:${port}")`).join(' ')
  return `(version 1)\n(deny default)\n(allow process*)\n(allow sysctl-read)\n(allow file-read*)\n(allow file-write* (subpath "/tmp"))\n(allow network-outbound (remote ip "127.0.0.1") ${loopback})\n(allow network-inbound (local ip "127.0.0.1"))\n`
}

export async function launchContainedProductionApp(options) {
  const {
    executable,
    appDir,
    fixtureEnv = {},
    cwd = appDir,
    expectedEntry = join(appDir, 'out/main/index.js'),
    requestedBridgePort,
    signal,
    timeoutMs = 30_000,
    ownedProcesses = createOwnedProcesses({ signal }),
    evidence = async () => {},
  } = options
  if (process.platform !== 'darwin') throw new Error('contained production launch requires macOS')
  if (!executable || !appDir || !requestedBridgePort) throw new Error('missing launch options')
  const actualEntry = resolve(appDir, 'out/main/index.js')
  if (resolve(expectedEntry) !== actualEntry) throw new Error('unexpected production entry')
  signal?.throwIfAborted()
  const inspectorPort = await reservePort()
  const probePort = await reservePort()
  const profile = Buffer.from(seatbeltProfile([inspectorPort, probePort, requestedBridgePort]))
  const profileHash = createHash('sha256').update(profile).digest('hex')
  const nonce = randomBytes(24).toString('hex')
  const receipt = createReceiptServer(probePort, nonce)
  const app = ownedProcesses.start('/usr/bin/sandbox-exec', [
    '-p', profile.toString('utf8'), executable,
    `--inspect-brk=127.0.0.1:${inspectorPort}`,
    appDir,
  ], { cwd, env: fixtureEnv })
  let inspector
  let resumed = false
  try {
    inspector = await connectUpgradeInspector(app, { signal, timeoutMs })
    const observation = await inspector.evaluate(`(() => {
      const { spawn } = require('node:child_process');
      const source = ${JSON.stringify(probeSource)};
      const nonce = ${JSON.stringify(nonce)};
      const port = ${probePort};
      const run = (role, extra = []) => new Promise(resolve => {
        const child = spawn(process.execPath, ['-e', source, nonce, String(port), role, ...extra], { stdio: ['ignore','ignore','pipe'] });
        let error = ''; child.stderr.on('data', chunk => error += chunk);
        child.on('close', code => resolve({ role, pid: child.pid, code, error }));
      });
      return Promise.all([run('child', [source]), run('grandchild')]);
    })()`)
    const receipts = await receipt.wait(timeoutMs, signal)
    if (!Array.isArray(receipts) || receipts.length < 2 || !receipts.some((receipt) => receipt.role === 'child') || !receipts.some((receipt) => receipt.role === 'grandchild') || !observation?.every((result) => result.code === 0)) throw new Error('containment probe receipts missing')
    const proof = { policy: profile.toString('base64'), policyHash: profileHash, nonce, observations: receipts, process: { pid: app.child.pid, entry: actualEntry }, probe: observation }
    await evidence(proof)
    await inspector.resume()
    resumed = true
    return { app, inspector, policyHash: profileHash, proof, stop: () => ownedProcesses.stop(app) }
  } catch (error) {
    await ownedProcesses.stop(app).catch(() => {})
    throw error
  } finally {
    receipt.close()
    if (!resumed) inspector?.close()
  }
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
    socket.on('data', (chunk) => { body += chunk.toString().slice(0, 2048) })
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
  server.listen(port, '127.0.0.1')
  return {
    wait(timeoutMs, signal) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('containment probe timed out')), timeoutMs)
        const abort = () => reject(new Error('containment probe aborted'))
        resolveWait = (value) => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(value) }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    },
    close() { server.close() },
  }
}
