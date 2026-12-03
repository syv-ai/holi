import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

// PR demo recordings: `pnpm demo record` (scripts/demo/cli.mjs) builds Holi and
// runs this config over the `*.demo.ts` specs in DEMO_DIR. Specs are throwaway,
// written per PR, so they live outside the repository (default
// <tmp>/holi-demos); each video lands in DEMO_DIR/output/<test>/video.webm.
// The app, its profile and the recording are scripts/demo/fixture.ts.
const DEMO_DIR = resolve(process.env['DEMO_DIR'] ?? join(tmpdir(), 'holi-demos'))

export default defineConfig({
  testDir: DEMO_DIR,
  testMatch: /.*\.demo\.ts/,
  outputDir: join(DEMO_DIR, 'output'),
  // Maps `holi-demo` to the fixture for specs outside the repository.
  tsconfig: './scripts/demo/tsconfig.json',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  // A recording lingers on purpose, and the app starts cold.
  timeout: 180_000,
})
