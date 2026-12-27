import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'

export async function exportIpaIos(root = resolve(import.meta.dirname, '..'), env = process.env) {
  const optionsPath = env.HOLI_IOS_EXPORT_OPTIONS
  const bundleIdentifier = env.HOLI_IOS_BUNDLE_IDENTIFIER
  const teamIdentifier = env.HOLI_IOS_TEAM_IDENTIFIER
  if (!optionsPath || !bundleIdentifier || !teamIdentifier)
    throw new Error(
      'Set HOLI_IOS_EXPORT_OPTIONS, HOLI_IOS_BUNDLE_IDENTIFIER and HOLI_IOS_TEAM_IDENTIFIER for explicit signed export',
    )
  const absoluteOptionsPath = resolve(optionsPath)
  await access(absoluteOptionsPath)
  const plistResult = spawnSync('plutil', ['-convert', 'json', '-o', '-', absoluteOptionsPath], {
    encoding: 'utf8',
  })
  if (plistResult.error) throw plistResult.error
  if (plistResult.status !== 0) throw new Error('Cannot read the export options plist')
  const parsed = JSON.parse(plistResult.stdout)
  if (parsed.method !== 'app-store' || parsed.teamID !== teamIdentifier)
    throw new Error('Export options must target App Store distribution and the configured team')
  if (!parsed.provisioningProfiles || !(bundleIdentifier in parsed.provisioningProfiles))
    throw new Error('Export options must provide a profile for the configured bundle identifier')
  const output = join(root, '.artifacts/ios')
  const archive = join(output, 'Holi.xcarchive')
  const exportPath = join(output, 'distribution')
  await access(archive)
  await rm(exportPath, { recursive: true, force: true })
  await mkdir(exportPath, { recursive: true })
  const result = spawnSync(
    'xcodebuild',
    [
      '-exportArchive',
      '-archivePath',
      archive,
      '-exportPath',
      exportPath,
      '-exportOptionsPlist',
      absoluteOptionsPath,
    ],
    { cwd: root, encoding: 'utf8', stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`xcodebuild export exited ${result.status}`)
  const ipaFiles = (await readdir(exportPath)).filter((name) => name.endsWith('.ipa'))
  if (ipaFiles.length !== 1) throw new Error(`Expected one exported IPA, found ${ipaFiles.length}`)
  const ipa = join(exportPath, ipaFiles[0])
  const receipt = {
    archive: 'Holi.xcarchive',
    ipa: `distribution/${ipaFiles[0]}`,
    bundleIdentifier,
    teamIdentifier,
    method: parsed.method,
    exportOptions: absoluteOptionsPath,
    exportedAt: new Date().toISOString(),
  }
  await writeFile(join(exportPath, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`)
  console.log(`Exported signed IPA: ${ipa}`)
}

if (import.meta.main) await exportIpaIos()
