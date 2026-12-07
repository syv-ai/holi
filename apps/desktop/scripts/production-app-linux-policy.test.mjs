import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import test from 'node:test'

const execFileAsync = promisify(execFile)
const source = fileURLToPath(new URL('./production-app-linux-policy.c', import.meta.url))
const timeout = 15_000

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    child.stdout.on('data', (data) => {
      stdout += data
    })
    child.stderr.on('data', (data) => {
      stderr += data
    })
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
  })
}

test(
  'production Linux policy constrains child and grandchild TCP',
  { skip: process.platform !== 'linux' && 'requires Linux namespaces and Landlock' },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'holi-linux-policy-'))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const binary = join(directory, 'policy')
    await execFileAsync('cc', ['-O2', '-Wall', '-Wextra', '-Werror', source, '-o', binary])

    const sentinel = join(directory, 'sentinel')
    const bad = await run(binary, [
      '0',
      process.execPath,
      '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'ran')`,
    ])
    assert.notEqual(bad.code, 0)
    await assert.rejects(import('node:fs/promises').then(({ access }) => access(sentinel)))

    const uncontained = await run(binary, ['32123', process.execPath, '-e', 'process.exit(0)'])
    assert.notEqual(uncontained.code, 0)

    const server = spawn(
      process.execPath,
      [
        '-e',
        `const s=require('node:net').createServer(c=>c.end('ok'));s.listen(0,'127.0.0.1',()=>console.log(s.address().port))`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('loopback server startup timed out')),
        timeout,
      )
      server.stdout.once('data', (data) => {
        clearTimeout(timer)
        resolve(Number(String(data).trim()))
      })
      server.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    t.after(() => {
      if (server.exitCode === null) server.kill('SIGTERM')
    })
    const program = `const net=require('node:net'),cp=require('node:child_process');const port=Number(process.argv[1]);function probe(p){return new Promise(r=>{const s=net.connect(p,'127.0.0.1');let data='';s.setTimeout(1500);s.on('data',d=>data+=d);s.on('error',e=>r(e.code));s.on('timeout',()=>{s.destroy();r('TIMEOUT')});s.on('end',()=>r(data==='ok'?'ok':'BAD_RESPONSE'))})} (async()=>{const allowed=await probe(port);console.log('child-allowed:'+allowed);for(const p of [port+1,80]){const result=await probe(p);console.log('child-denied:'+result);if(!['EACCES','EPERM'].includes(result))process.exitCode=1}const grand=cp.spawnSync(process.execPath,['-e',\`const net=require('node:net');const s=net.connect(Number(process.argv[1]),'127.0.0.1');s.on('error',e=>{console.log(e.code);process.exit(['EACCES','EPERM'].includes(e.code)?0:1)});s.on('data',d=>{console.log(d.toString());process.exit(1)})\`,String(port)]);console.log('grandchild:'+grand.stdout.toString().trim());if(allowed!=='ok'||grand.status!==0)process.exitCode=1})().catch(()=>process.exit(1))`
    const contained = await run('unshare', [
      '--user',
      '--map-current-user',
      '--net',
      '--keep-caps',
      'sh',
      '-c',
      'ip link set lo up && exec "$@"',
      'fixture',
      binary,
      String(port),
      process.execPath,
      '-e',
      program,
      String(port),
    ])
    assert.equal(
      contained.code,
      0,
      `contained policy failed: ${contained.stderr}${contained.stdout}`,
    )
    assert.match(contained.stdout, /child-allowed:ok/)
    assert.equal((contained.stdout.match(/child-denied:(?:EACCES|EPERM)/g) ?? []).length, 2)
    assert.match(contained.stdout, /grandchild:(?:EACCES|EPERM)/)
  },
)
