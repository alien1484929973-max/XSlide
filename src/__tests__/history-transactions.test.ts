import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { setActivePinia, createPinia } from 'pinia'
import { useSlidesStore } from '../store/slides'
import { useSnapshotStore } from '../store/snapshot'
import useHistorySnapshot from '../hooks/useHistorySnapshot'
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
  // A sort immediately after another edit must preserve the intermediate document.
  slides.setSlides([{ id: 'a', elements: [] }, { id: 'b', elements: [] }])
  slides.updateSlideIndex(0)
  const before = snapshots.addSnapshot()
  slides.setSlides([slides.slides[1], slides.slides[0]])
  slides.updateSlideIndex(1)
  const after = snapshots.addSnapshot(0)
  await Promise.all([before, after])
  await snapshots.unDo()
  assert.equal(slides.currentSlide.id, 'a')
  assert.equal(slides.slideIndex, 0)
  await snapshots.reDo()
  assert.equal(slides.currentSlide.id, 'a')
  assert.equal(slides.slideIndex, 1)
  const history = useHistorySnapshot()
  slides.updateSlide({ remark: 'edit pending during Undo' })
  history.addHistorySnapshot()
  await history.undo()
  assert.equal(slides.currentSlide.remark, undefined)
  await history.redo()
  assert.equal(slides.currentSlide.remark, 'edit pending during Undo')
  slides.setViewportSize(1920)
  slides.setViewportRatio(0.75)
  slides.setTheme({ backgroundColor: '#010203' })
  await snapshots.addSnapshot()
  await snapshots.unDo()
  assert.equal(slides.viewportSize, 1000)
  assert.equal(slides.viewportRatio, 0.5625)
  await snapshots.reDo()
  assert.equal(slides.theme.backgroundColor, '#010203')
  assert.equal(slides.viewportRatio, 0.75)
  await db.delete()
})

test('batch deletion ignores stale IDs and moves section labels only within the same section', () => {
  setActivePinia(createPinia())
  const store = useSlidesStore()
  store.setSlides([
    { id: 'a', elements: [], sectionTag: { id: 'first', title: 'Part A' } },
    { id: 'b', elements: [] }, { id: 'c', elements: [] },
    { id: 'd', elements: [], sectionTag: { id: 'last', title: 'Part B' } },
  ])
  store.deleteSlide(['missing', 'a', 'a', 'b'])
  assert.deepEqual(store.slides.map(slide => [slide.id, slide.sectionTag?.id]), [['c', 'first'], ['d', 'last']])
  store.updateSlide({ hidden: true }, 'missing')
  store.updateElement({ id: 'bad', slideId: 'gone', props: { top: 0 } })
  store.deleteSlide([])
  assert.equal(store.currentSlide.id, 'c')
})
