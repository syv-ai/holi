import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    tags: [{ name: 'macos', skip: process.platform !== 'darwin' }],
  },
})
