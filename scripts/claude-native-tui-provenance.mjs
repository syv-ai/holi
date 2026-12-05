import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, relative, isAbsolute, join } from 'node:path'
import { resolveNativeBinary } from './claude-compatibility.mjs'

export const CLAUDE_NATIVE_VERSION = '2.1.319'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Resolve and fingerprint the exact platform package within its supplied installation. */
export async function claudeNativeTuiProvenance(
  install,
  { os = process.platform, cpu = process.arch, requireRegistryLock = false } = {},
) {
  const installation = await realpath(resolve(install))
  const base = join(installation, 'node_modules', '@anthropic-ai')
  const wrapperPath = join(base, 'claude-code', 'package.json')
  const nativePath = join(base, `claude-code-${os}-${cpu}`, 'package.json')
  const binary = await resolveNativeBinary(installation, CLAUDE_NATIVE_VERSION, os, cpu)
  const canonicalBinary = await realpath(binary)
  const rel = relative(installation, canonicalBinary)
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error('Claude executable escaped its owned installation')
  const [wrapperBytes, nativeBytes, executableBytes, info] = await Promise.all([
    readFile(wrapperPath),
    readFile(nativePath),
    readFile(canonicalBinary),
    stat(canonicalBinary),
  ])
  if (!info.isFile() || info.size === 0) throw new Error('Claude executable payload is invalid')
  const wrapper = JSON.parse(wrapperBytes)
  const native = JSON.parse(nativeBytes)
  let origin = { verified: false, method: 'installed manifests and hashes only' }
  if (requireRegistryLock) {
    const lockBytes = await readFile(join(installation, 'package-lock.json'))
    const lock = JSON.parse(lockBytes)
    const names = ['@anthropic-ai/claude-code', '@anthropic-ai/claude-code-' + os + '-' + cpu]
    const packages = names.map((name) => {
      const entry = lock.packages?.['node_modules/' + name]
      if (
        !entry ||
        entry.version !== CLAUDE_NATIVE_VERSION ||
        typeof entry.resolved !== 'string' ||
        typeof entry.integrity !== 'string'
      )
        throw new Error('Claude registry lock is missing its exact pinned package')
      const url = new URL(entry.resolved)
      if (
        url.protocol !== 'https:' ||
        url.hostname !== 'registry.npmjs.org' ||
        url.username ||
        url.password ||
        !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity)
      )
        throw new Error('Claude registry lock has untrusted origin or integrity')
      return { name, version: entry.version, resolved: entry.resolved, integrity: entry.integrity }
    })
    origin = {
      verified: false,
      method:
        'npm official HTTPS registry lock and SRI recorded; not independent registry attestation',
      lockfileSha256: digest(lockBytes),
      packages,
    }
  }
  return {
    origin,
    version: CLAUDE_NATIVE_VERSION,
    platform: `${os}-${cpu}`,
    installation,
    wrapper: { version: wrapper.version, sha256: digest(wrapperBytes) },
    native: { name: native.name, version: native.version, sha256: digest(nativeBytes) },
    executable: { path: canonicalBinary, bytes: info.size, sha256: digest(executableBytes) },
  }
}
