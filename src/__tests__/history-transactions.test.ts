import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setActivePinia, createPinia } from 'pinia'
import { useSlidesStore } from '../store/slides'
import { useSnapshotStore } from '../store/snapshot'
import { db } from '../utils/database'

test('atomic agent history survives trailing debounce and failed guards', async () => {
  setActivePinia(createPinia())
  const slides = useSlidesStore()
  const snapshots = useSnapshotStore()
  slides.setSlides([{ id: 'original', elements: [] }])
  await snapshots.resetSnapshotDatabase()
  slides.updateSlide({ remark: 'unsnapshotted user edit' })
  await snapshots.commitSlidesTransaction([{ ...slides.slides[0], remark: 'agent edit' }], () => undefined, async () => {
    await Promise.resolve()
    slides.updateSlide({ remark: 'agent edit after layout' })
  })
  await snapshots.addSnapshot()
  assert.equal(snapshots.snapshotLength, 3)
  await snapshots.unDo()
  assert.equal(slides.slides[0].remark, 'unsnapshotted user edit')
  await snapshots.reDo()
  assert.equal(slides.slides[0].remark, 'agent edit after layout')
  const oldLength = snapshots.snapshotLength
  let checks = 0
  await assert.rejects(() => snapshots.commitSlidesTransaction([{ id: 'bad', elements: [] }], () => {
    if (++checks === 2) throw new Error('stale') 
  }), /stale/)
  assert.equal(snapshots.snapshotLength, oldLength)
  assert.equal((await db.snapshots.count()), oldLength)
  assert.equal(slides.slides[0].id, 'original')
  for (let index = 0; index < 22; index++) {
    slides.updateSlide({ remark: `edit-${index}` })
    await snapshots.addSnapshot()
  }
  assert.equal(snapshots.snapshotLength, 20)
  assert.equal(snapshots.snapshotCursor, 19)
  await snapshots.unDo()
  assert.equal(slides.slides[0].remark, 'edit-20')
  await db.delete()
})
