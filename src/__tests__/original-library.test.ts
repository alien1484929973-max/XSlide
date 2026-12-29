import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createBlankPresentation } from '../utils/presentation'
import { forgetOriginal, rememberOriginal, restoreOriginal } from '../services/originalLibrary'

test('native source needs explicit opt-in, matching document and original page identities', async () => {
  const baseline = createBlankPresentation()
  const original = { baseline, exactIds: new Set(['id']), file: new File(['bytes'], 'WPS.pptx') }
  assert.equal(await restoreOriginal('doc', baseline.slides), null)
  await rememberOriginal('doc', original)
  assert.equal(await restoreOriginal('copy', baseline.slides), null)
  assert.equal(await restoreOriginal('doc', createBlankPresentation().slides), null)
  const restored = await restoreOriginal('doc', baseline.slides)
  assert.equal(restored?.file.name, 'WPS.pptx')
  assert.equal(await restored?.file.text(), 'bytes')
  assert.deepEqual(restored?.exactIds, original.exactIds)
  assert.deepEqual(restored?.baseline, baseline)
  await forgetOriginal('doc')
  assert.equal(await restoreOriginal('doc', baseline.slides), null)
})
