import { mkdtemp, mkdir, writeFile, rm, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveIos } from '../scripts/archive-ios.mjs'
import { exportIpaIos } from '../scripts/export-ipa-ios.mjs'
import { expect, test } from 'vitest'
import { validateArchiveEvidence } from '../scripts/archive-checks.mjs'

function deviceArchive() {
  return {
    archiveInfo: { ApplicationProperties: { ApplicationPath: 'Applications/mobile.app' } },
    appInfo: {
      CFBundleExecutable: 'mobile',
      CFBundleIdentifier: 'ai.syv.holi.compatibility',
      DTPlatformName: 'iphoneos',
      CFBundleSupportedPlatforms: ['iPhoneOS'],
      MinimumOSVersion: '26.0',
    },
    settings: {
      CONFIGURATION: 'Release',
      CODE_SIGNING_ALLOWED: 'NO',
      SDK_NAME: 'iphoneos26.2',
      PLATFORM_NAME: 'iphoneos',
      PRODUCT_BUNDLE_IDENTIFIER: 'ai.syv.holi.compatibility',
      IPHONEOS_DEPLOYMENT_TARGET: '26.0',
    },
    architectures: ['arm64'],
    buildVersion: 'platform IOS\n minos 26.0\n sdk 26.2\n',
    signed: false,
    gitSha: 'a'.repeat(40),
    bundleFiles: [
      'PrivacyInfo.xcprivacy',
      'app/package.json',
      'app/bundle.mjs',
      'app/shared-bundle-graph.json',
    ],
  }
}

test('signed export requires explicit local distribution settings', async () => {
  await expect(exportIpaIos('/tmp/holi-export-test', {})).rejects.toThrow(/explicit signed export/)
})

test('accepts unsigned Release device evidence with the application and shared graph', () => {
  expect(() => validateArchiveEvidence(deviceArchive())).not.toThrow()
})

test('refuses release artifacts without a bundled app privacy manifest', () => {
  const archive = deviceArchive()
  archive.bundleFiles = archive.bundleFiles.filter((name) => name !== 'PrivacyInfo.xcprivacy')
  expect(() => validateArchiveEvidence(archive)).toThrow(/privacy manifest/)
})

test('rejects an arm64 simulator even though its architecture matches the device', () => {
  const evidence = deviceArchive()
  evidence.buildVersion = 'platform IOSSIMULATOR\n minos 26.0\n sdk 26.2\n'
  expect(() => validateArchiveEvidence(evidence)).toThrow()
})

test('signed distribution checks the actual app against the provisioned release', () => {
  const distribution = {
    bundle: 'example.holi',
    team: 'EXAMPLETEA',
    build: '2',
    version: '1.0.0',
    client: 'public-client',
  }
  const device = deviceArchive()
  const evidence = {
    ...device,
    signed: true,
    distribution,
    archiveInfo: {
      ApplicationProperties: {
        ...device.archiveInfo.ApplicationProperties,
        Team: distribution.team,
      },
    },
    settings: {
      ...device.settings,
      CODE_SIGNING_ALLOWED: 'YES',
      PRODUCT_BUNDLE_IDENTIFIER: distribution.bundle,
    },
    appInfo: {
      ...device.appInfo,
      CFBundleIdentifier: distribution.bundle,
      CFBundleVersion: distribution.build,
      CFBundleShortVersionString: distribution.version,
      HoliGitHubOAuthClientID: distribution.client,
      CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconName: 'AppIcon' } },
    },
  }
  expect(() => validateArchiveEvidence(evidence)).not.toThrow()
  for (const mismatch of [
    { signed: false },
    { distribution: { ...distribution, team: 'OTHER' } },
    { distribution: { ...distribution, build: '1' } },
    { distribution: { ...distribution, bundle: 'example.different' } },
    { distribution: { ...distribution, client: '' } },
  ])
    expect(() => validateArchiveEvidence({ ...evidence, ...mismatch })).toThrow()
})

test('rejects signed archives and signing metadata', () => {
  const signed = deviceArchive()
  signed.signed = true
  expect(() => validateArchiveEvidence(signed)).toThrow()
  const provisioned = deviceArchive()
  provisioned.archiveInfo.ApplicationProperties.SigningIdentity = 'Apple Development'
  expect(() => validateArchiveEvidence(provisioned)).toThrow()
})

test('rejects Debug builds and inconsistent deployment metadata', () => {
  const debug = deviceArchive()
  debug.settings.CONFIGURATION = 'Debug'
  expect(() => validateArchiveEvidence(debug)).toThrow()
  const oldTarget = deviceArchive()
  oldTarget.appInfo.MinimumOSVersion = '25.0'
  expect(() => validateArchiveEvidence(oldTarget)).toThrow()
})

test('rejects archives without executable app code or shared-graph evidence', () => {
  for (const missing of ['app/bundle.mjs', 'app/shared-bundle-graph.json']) {
    const evidence = deviceArchive()
    evidence.bundleFiles = evidence.bundleFiles.filter((name) => name !== missing)
    expect(() => validateArchiveEvidence(evidence)).toThrow()
  }
})

test('rejects paths outside the application products and mismatched bundle identity', () => {
  const outside = deviceArchive()
  outside.archiveInfo.ApplicationProperties.ApplicationPath = 'Applications/../../other.app'
  expect(() => validateArchiveEvidence(outside)).toThrow()
  const otherApp = deviceArchive()
  otherApp.appInfo.CFBundleIdentifier = 'another.app'
  expect(() => validateArchiveEvidence(otherApp)).toThrow()
})

test('failed archive commands cannot leave prior success artifacts advertised', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-801-failure-'))
  try {
    const output = join(root, '.artifacts/ios')
    await mkdir(join(output, 'Holi.xcarchive'), { recursive: true })
    await writeFile(join(output, 'receipt.json'), '{"gitSha":"old"}')
    await writeFile(join(output, 'Holi.xcarchive.tar.gz'), 'old archive')
    await mkdir(join(root, 'scripts'))
    await writeFile(join(root, 'scripts/build-libgit2-ios.mjs'), 'process.exit(7)')
    await expect(archiveIos(root)).rejects.toThrow(/exited 7/)
    for (const file of ['receipt.json', 'Holi.xcarchive', 'Holi.xcarchive.tar.gz'])
      await expect(access(join(output, file))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
