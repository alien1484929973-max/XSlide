import Dexie, { type Table } from 'dexie'
import type { OriginalPptx } from '@/utils/pptxOriginal'
import type { Slide } from '@/types/slides'

// Only the user can opt in. This cache is local to the browser and never
// included in a presentation request, an exported JSON or a player document.
type Record = Omit<OriginalPptx, 'file'> & { id: string; bytes: ArrayBuffer; filename: string }

const cache = new Dexie('XSlide_PptxOriginals') as Dexie & { originals: Table<Record, string> }
cache.version(1).stores({ originals: 'id' })

export const rememberOriginal = async (id: string, original: OriginalPptx) => {
  if (!id) throw new Error('请先保存文稿')
  const { file, exactIds, baseline } = original
  const bytes = await file.arrayBuffer()
  await cache.originals.put({ id, bytes, filename: file.name, exactIds, baseline })
}

export const forgetOriginal = (id: string) => cache.originals.delete(id)

export const restoreOriginal = async (id: string, slides: Slide[]): Promise<OriginalPptx | null> => {
  const row = await cache.originals.get(id)
  if (!row) return null
  const pages = new Set(slides.map(slide => slide.id))
  if (!row.baseline.slides.some(slide => pages.has(slide.id))) return null
  return {
    file: new File([row.bytes], row.filename, { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }),
    baseline: row.baseline,
    exactIds: row.exactIds,
  }
}
