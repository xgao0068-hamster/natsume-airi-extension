import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['extension/**/*.test.ts', 'scripts/**/*.test.ts'],
    environment: 'node',
  },
})
