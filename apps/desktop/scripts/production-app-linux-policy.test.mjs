import assert from 'node:assert/strict'
import { mkdtemp, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createOwnedProcesses } from './owned-processes.mjs'

async function policyFixture() {
  const net = require('node:net')
  const { spawn } = require('node:child_process')
  const nonce = 'owned-policy-receipt'
  async function connect(host, port) {
    return new Promise((resolve) => {
      const socket = net.connect({ host, port })
      let body = ''
      socket.setTimeout(1500, () => {
        socket.destroy()
        resolve('TIMEOUT')
      })
      socket.on('data', (chunk) => {
        body += chunk
      })
      socket.once('error', (error) => resolve(error.code))
      socket.once('end', () => resolve(body))
    })
  }
  const grandchild = process.argv[1] === 'grandchild'
  let server
  if (!grandchild) {
    server = net.createServer((socket) => socket.end(nonce))
    await new Promise((resolve) => server.listen(32123, '127.0.0.1', resolve))
  }
  try {
    const allowed = await connect('127.0.0.1', 32123)
    const excluded = await connect('127.0.0.1', 32124)
    const external = await connect('192.0.2.1', 80)
    if (
      allowed !== nonce ||
      !['EACCES', 'EPERM'].includes(excluded) ||
      !['EACCES', 'EPERM'].includes(external)
    )
      throw new Error('inherited network contract failed')
    if (!grandchild) {
      const child = spawn(
        process.execPath,
        [
          '--input-type=commonjs',
          '-e',
          '(' +
            policyFixture.toString() +
            ')().catch(error => { console.error(error); process.exitCode = 1 })',
          'grandchild',
        ],
        { stdio: ['ignore', 'inherit', 'inherit'] },
      )
      const exit = await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', resolve)
      })
      if (exit !== 0) throw new Error('grandchild policy failed')
    }
    console.log(
      JSON.stringify({ role: grandchild ? 'grandchild' : 'child', allowed, excluded, external }),
    )
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
  }
}

test(
  'Linux policy refuses unsafe execution and constrains child and grandchild TCP',
  { skip: process.platform !== 'linux' && 'requires Linux namespaces and Landlock' },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'holi-linux-policy-'))
    const owned = createOwnedProcesses()
    async function run(command, args) {
      const record = owned.start(command, args, { outputLimit: 8192 })
      const timer = setTimeout(() => {
        owned.stop(record).catch(() => {})
      }, 15000)
      try {
        const exit = await record.exited
        return { ...exit, output: record.output }
      } finally {
        clearTimeout(timer)
        await owned.stop(record)
      }
    }
    try {
      const binary = join(directory, 'policy')
      await owned.run('cc', [
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        fileURLToPath(new URL('./production-app-linux-policy.c', import.meta.url)),
        '-o',
        binary,
      ])
      const sentinel = join(directory, 'sentinel')
      for (const ports of ['0', '32123,,32124', '32123,32123', '+32123']) {
        const invalid = await run(binary, [
          ports,
          process.execPath,
          '-e',
          'require("node:fs").writeFileSync(' + JSON.stringify(sentinel) + ', "ran")',
        ])
        assert.notEqual(invalid.code, 0)
        await assert.rejects(access(sentinel), { code: 'ENOENT' })
      }
      assert.notEqual(
        (await run(binary, ['32123', process.execPath, '-e', 'process.exit(0)'])).code,
        0,
      )
      const result = await run('unshare', [
        '--user',
        '--map-current-user',
        '--net',
        '--pid',
        '--fork',
        '--kill-child=KILL',
        '--mount-proc',
        '--keep-caps',
        'sh',
        '-c',
        'ip link set lo up && "$@"; status=$?; exit "$status"',
        'fixture',
        binary,
        '32123',
        process.execPath,
        '--input-type=commonjs',
        '-e',
        '(' +
          policyFixture.toString() +
          ')().catch(error => { console.error(error); process.exitCode = 1 })',
      ])
      assert.equal(result.code, 0, result.output)
      const receipts = result.output
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      assert.deepEqual(receipts.map((item) => item.role).sort(), ['child', 'grandchild'])
      for (const receipt of receipts) {
        assert.equal(receipt.allowed, 'owned-policy-receipt')
        assert.ok(['EACCES', 'EPERM'].includes(receipt.excluded))
        assert.ok(['EACCES', 'EPERM'].includes(receipt.external))
      }
    } finally {
      await owned.stopAll()
      await rm(directory, { recursive: true, force: false })
    }
  },
)
