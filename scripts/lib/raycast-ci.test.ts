import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

function read(path: string) {
  return readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
}

it('installs the locked Raycast dependencies before type checking in CI', () => {
  const workflow = read('.github/workflows/ci.yml')
  expect(workflow).toMatch(/^\s*npm ci --prefix raycast\b[^\n]*\n\s*npm run typecheck --prefix raycast\b/m)
})

it('keeps the Raycast lockfile in sync with both dependency groups', () => {
  const manifest = JSON.parse(read('raycast/package.json'))
  const lock = JSON.parse(read('raycast/package-lock.json'))
  expect(lock.packages[''].dependencies).toEqual(manifest.dependencies)
  expect(lock.packages[''].devDependencies).toEqual(manifest.devDependencies)
})
