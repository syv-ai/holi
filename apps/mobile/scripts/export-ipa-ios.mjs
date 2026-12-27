import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveIos } from './archive-ios.mjs'

export async function exportIpaIos(root = resolve(import.meta.dirname, '..'), env = process.env) {
  const {
    HOLI_IOS_TEAM_IDENTIFIER: team,
    HOLI_IOS_BUNDLE_IDENTIFIER: bundle,
    HOLI_IOS_PROFILE_UUID: profile,
    HOLI_IOS_VERSION: version,
    HOLI_IOS_BUILD: build,
    HOLI_IOS_GITHUB_CLIENT_ID: client,
  } = env
  if (
    !/^[A-Z0-9]{10}$/.test(team ?? '') ||
    !/^[a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)+$/.test(bundle ?? '') ||
    bundle === 'ai.syv.holi.compatibility' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(profile ?? '') ||
    !/^[0-9]+[.][0-9]+[.][0-9]+$/.test(version ?? '') ||
    !/^[1-9][0-9]{0,3}(?:[.][0-9]{1,2}){0,2}$/.test(build ?? '') ||
    !/^[a-zA-Z0-9]{20}$/.test(client ?? '')
  )
    throw new Error(
      'Provide valid team, bundle, profile UUID, version, build and public GitHub OAuth client ID for explicit signed export',
    )
  const { archive, output, receipt } = await archiveIos(root, {
    team,
    bundle,
    profile,
    version,
    build,
    client,
  })
  const options = join(output, 'ExportOptions.plist')
  await writeFile(
    options,
    JSON.stringify({
      method: 'app-store-connect',
      destination: 'export',
      signingStyle: 'manual',
      signingCertificate: 'Apple Distribution',
      teamID: team,
      provisioningProfiles: { [bundle]: profile },
      manageAppVersionAndBuildNumber: false,
    }),
  )
  execFileSync('plutil', ['-convert', 'xml1', options])
  const destination = join(output, 'export')
  execFileSync(
    'xcodebuild',
    [
      '-exportArchive',
      '-archivePath',
      archive,
      '-exportPath',
      destination,
      '-exportOptionsPlist',
      options,
    ],
    { cwd: root, stdio: 'inherit' },
  )
  const files = (await readdir(destination)).filter((file) => file.endsWith('.ipa'))
  if (files.length !== 1) throw new Error('Expected exactly one exported IPA')
  const ipa = join(destination, files[0])
  const ipaSha256 = createHash('sha256')
    .update(await readFile(ipa))
    .digest('hex')
  await writeFile(
    join(output, 'export.json'),
    JSON.stringify(
      {
        gitSha: receipt.gitSha,
        archiveSha256: receipt.archiveSha256,
        ipaSha256,
        bundle,
        team,
        version,
        build,
      },
      null,
      2,
    ) + '\n',
  )
  console.log('Exported signed IPA: ' + ipa)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await exportIpaIos()
