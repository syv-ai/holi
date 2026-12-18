import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const DEMO_DIR = resolve(process.env['DEMO_DIR'] ?? join(tmpdir(), 'holi-demos'))

export default defineConfig({
  testDir: DEMO_DIR,
  testMatch: /.*\.demo\.ts/,
  outputDir: join(DEMO_DIR, 'output'),
  tsconfig: './scripts/demo/tsconfig.json',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 180_000,
})
