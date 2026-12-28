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
  return {
    index: store.slideIndex,
    slides: JSON.parse(JSON.stringify(store.slides)) as Slide[],
    theme: JSON.parse(JSON.stringify(store.theme)) as typeof store.theme,
    viewportSize: store.viewportSize,
    viewportRatio: store.viewportRatio,
  }
}

// Called inside a Dexie transaction. Duplicate trailing snapshots can come from
// pending editor debounce timers after an agent batch and must not consume Undo.
const appendSnapshot = async (cursor: number, snapshot: ReturnType<typeof capture>, previousIndex = snapshot.index) => {
  // Read one document plus lightweight keys, never deserialize the entire undo stack.
  const keys = await db.snapshots.toCollection().primaryKeys()
  const current = cursor >= 0 && cursor < keys.length ? await db.snapshots.get(keys[cursor]) : undefined
  if (current && current.viewportSize === snapshot.viewportSize && current.viewportRatio === snapshot.viewportRatio &&
      JSON.stringify(current.theme) === JSON.stringify(snapshot.theme) && JSON.stringify(current.slides) === JSON.stringify(snapshot.slides)) {
    await db.snapshots.update(current.id, { index: snapshot.index })
    return { snapshotCursor: cursor, snapshotLength: keys.length }
  }
  const retained = keys.slice(0, cursor + 1)
  const removed = keys.slice(cursor + 1)
  if (retained.length >= 20) removed.push(retained.shift()!)
  if (retained.length) await db.snapshots.update(retained[retained.length - 1], { index: previousIndex })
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
    resetSnapshotDatabase() {
      const snapshot = capture()
      return enqueue(async () => {
        const state = await db.transaction('rw', db.snapshots, db.writingBoardImgs, async () => {
          await db.snapshots.clear()
          await db.writingBoardImgs.clear()
          return appendSnapshot(-1, snapshot)
        })
        this.$patch(state)
      })
    },
    addSnapshot(previousSlideIndex?: number) {
      const snapshot = capture()
      return enqueue(async () => {
        const state = await db.transaction('rw', db.snapshots, () => appendSnapshot(this.snapshotCursor, snapshot, previousSlideIndex))
        this.$patch(state)
      })
    },
    // Stage both history states first. A failed write or stale-content guard
    // aborts the IndexedDB transaction before changing the live presentation.
    commitSlidesTransaction(slides: Slide[], guard: () => void, settle?: () => Promise<void>) {
      return enqueue(async () => {
        guard()
        const before = capture()
        const next = { ...before, index: Math.min(before.index, slides.length - 1), slides: JSON.parse(JSON.stringify(slides)) as Slide[] }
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
          const latest = await db.snapshots.toCollection().offset(state.snapshotCursor).first()
          if (latest) await db.snapshots.update(latest.id, capture())
        }
        this.$patch(state)
      })
    },
    unDo() {
      return this.moveHistory(-1)
    },
    reDo() {
      return this.moveHistory(1)
    },
    moveHistory(offset: -1 | 1) {
      return enqueue(async () => {
        const cursor = this.snapshotCursor + offset
        if (cursor < 0 || cursor >= this.snapshotLength) return
        const snapshot = await db.snapshots.toCollection().offset(cursor).first()
        if (!snapshot?.slides.length) return
        const store = useSlidesStore()
        store.setSlides(snapshot.slides)
        store.theme = snapshot.theme
        store.setViewportSize(snapshot.viewportSize)
        store.setViewportRatio(snapshot.viewportRatio)
        store.updateSlideIndex(Math.max(0, Math.min(snapshot.index, snapshot.slides.length - 1)))
        this.snapshotCursor = cursor
        useMainStore().setActiveElementIdList([])
        useMainStore().updateSelectedSlidesIndex([])
      })
    },
  },
})
