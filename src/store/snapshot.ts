import { defineStore } from 'pinia'
import { db } from '@/utils/database'
import type { Slide } from '@/types/slides'
import { useSlidesStore } from './slides'
import { useMainStore } from './main'

export interface ScreenState {
  snapshotCursor: number
  snapshotLength: number
}

let pending: Promise<unknown> = Promise.resolve()
const enqueue = <T>(callback: () => Promise<T>): Promise<T> => {
  const task = pending.then(callback)
  pending = task.catch(() => undefined)
  return task
}
const capture = () => {
  const store = useSlidesStore()
  return { index: store.slideIndex, slides: JSON.parse(JSON.stringify(store.slides)) as Slide[] }
}

// Called inside a Dexie transaction. Duplicate trailing snapshots can come from
// pending editor debounce timers after an agent batch and must not consume Undo.
const appendSnapshot = async (cursor: number, snapshot: ReturnType<typeof capture>) => {
  const snapshots = await db.snapshots.orderBy('id').toArray()
  const current = snapshots[cursor]
  if (current && JSON.stringify(current.slides) === JSON.stringify(snapshot.slides)) {
    await db.snapshots.update(current.id, { index: snapshot.index })
    return { snapshotCursor: cursor, snapshotLength: snapshots.length }
  }
  const retained = snapshots.slice(0, cursor + 1)
  const removed = snapshots.slice(cursor + 1).map(item => item.id)
  if (retained.length >= 20) removed.push(retained.shift()!.id)
  if (retained.length) await db.snapshots.update(retained[retained.length - 1].id, { index: snapshot.index })
  if (removed.length) await db.snapshots.bulkDelete(removed)
  await db.snapshots.add(snapshot)
  return { snapshotCursor: retained.length, snapshotLength: retained.length + 1 }
}

export const useSnapshotStore = defineStore('snapshot', {
  state: (): ScreenState => ({ snapshotCursor: -1, snapshotLength: 0 }),
  getters: {
    canUndo: state => state.snapshotCursor > 0,
    canRedo: state => state.snapshotCursor < state.snapshotLength - 1,
  },
  actions: {
    setSnapshotCursor(cursor: number) {
      this.snapshotCursor = cursor
    },
    setSnapshotLength(length: number) {
      this.snapshotLength = length
    },
    initSnapshotDatabase() {
      return enqueue(async () => {
        const state = await db.transaction('rw', db.snapshots, () => appendSnapshot(this.snapshotCursor, capture()))
        this.$patch(state)
      })
    },
    resetSnapshotDatabase() {
      return enqueue(async () => {
        const state = await db.transaction('rw', db.snapshots, db.writingBoardImgs, async () => {
          await db.snapshots.clear()
          await db.writingBoardImgs.clear()
          return appendSnapshot(-1, capture())
        })
        this.$patch(state)
      })
    },
    addSnapshot() {
      return enqueue(async () => {
        const state = await db.transaction('rw', db.snapshots, () => appendSnapshot(this.snapshotCursor, capture()))
        this.$patch(state)
      })
    },
    // Stage both history states first. A failed write or stale-content guard
    // aborts the IndexedDB transaction before changing the live presentation.
    commitSlidesTransaction(slides: Slide[], guard: () => void, settle?: () => Promise<void>) {
      return enqueue(async () => {
        guard()
        const before = capture()
        const next = { index: Math.min(before.index, slides.length - 1), slides: JSON.parse(JSON.stringify(slides)) as Slide[] }
        const state = await db.transaction('rw', db.snapshots, async () => {
          const baseline = await appendSnapshot(this.snapshotCursor, before)
          const final = await appendSnapshot(baseline.snapshotCursor, next)
          guard()
          return final
        })
        const store = useSlidesStore()
        store.setSlides(next.slides)
        store.updateSlideIndex(next.index)
        useMainStore().setActiveElementIdList([])
        if (settle) {
          await settle()
          // Auto-sized text can normalize its measured height on the first paint.
          // Include that normalization in this batch's final history state.
          const all = await db.snapshots.orderBy('id').toArray()
          const latest = all[state.snapshotCursor]
          if (latest) await db.snapshots.update(latest.id, capture())
        }
        this.$patch(state)
      })
    },
    unDo() {
      return enqueue(async () => {
        if (this.snapshotCursor <= 0) return
        const cursor = this.snapshotCursor - 1
        const snapshots = await db.snapshots.orderBy('id').toArray()
        const snapshot = snapshots[cursor]
        if (!snapshot) return
        const store = useSlidesStore()
        store.setSlides(snapshot.slides)
        store.updateSlideIndex(Math.min(snapshot.index, snapshot.slides.length - 1))
        this.snapshotCursor = cursor
        useMainStore().setActiveElementIdList([])
      })
    },
    reDo() {
      return enqueue(async () => {
        if (this.snapshotCursor >= this.snapshotLength - 1) return
        const cursor = this.snapshotCursor + 1
        const snapshots = await db.snapshots.orderBy('id').toArray()
        const snapshot = snapshots[cursor]
        if (!snapshot) return
        const store = useSlidesStore()
        store.setSlides(snapshot.slides)
        store.updateSlideIndex(Math.min(snapshot.index, snapshot.slides.length - 1))
        this.snapshotCursor = cursor
        useMainStore().setActiveElementIdList([])
      })
    },
  },
})
