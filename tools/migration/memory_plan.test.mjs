import assert from 'node:assert/strict'
import test from 'node:test'

import { findMissingMemories } from './memory_plan.mjs'

const example = { persona: 'card-one', description: 'Example', body: 'An example memory' }

test('matches existing facts after normalization and permits a retry', () => {
  assert.deepEqual(findMissingMemories([example], [{ ...example, body: ' An example memory ' }]), [])
  assert.deepEqual(findMissingMemories([example], []), [example])
})

test('holds separate counts for intentional duplicates and for different cards', () => {
  const other = { ...example, persona: 'card-two' }
  assert.deepEqual(findMissingMemories([example, example, other], [example]), [example, other])
  assert.deepEqual(findMissingMemories([example, example, other], [other, example, example]), [])
  assert.deepEqual(findMissingMemories([example], [{ ...example, persona: undefined }]), [example])
})
