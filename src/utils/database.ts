import Dexie, { type EntityTable } from 'dexie'
import { databaseId } from '@/store/main'
import type { Slide, SlideTheme } from '@/types/slides'
import { LOCALSTORAGE_KEY_DISCARDED_DB, discardedSessionIds, isDiscardedSnapshot } from '@/configs/storage'

export interface writingBoardImg {
  id: string
  dataURL: string
}

export interface Snapshot {
  id: number
  index: number
  slides: Slide[]
  theme: SlideTheme
  viewportSize: number
  viewportRatio: number
}

// Snapshot databases belong to one tab. Never clean other apps' or legacy libraries.
export const deleteDiscardedDB = async () => {
  const now = Date.now()
  const discarded = new Set(discardedSessionIds())
  const names = await Dexie.getDatabaseNames()
  for (const name of names) {
    if (isDiscardedSnapshot(name, discarded, now)) void Dexie.delete(name).catch(() => undefined)
  }
  localStorage.removeItem(LOCALSTORAGE_KEY_DISCARDED_DB)
}

const db = new Dexie(`XSlide_${databaseId}_${new Date().getTime()}`) as Dexie & {
  snapshots: EntityTable<Snapshot, 'id'>,
  writingBoardImgs: EntityTable<writingBoardImg, 'id'>,
}

db.version(1).stores({
  snapshots: '++id',
  writingBoardImgs: 'id',
})

export { db }
