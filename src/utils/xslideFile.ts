import { readPlayerDocument } from 'xslide-presentation-player'
import { decrypt } from './crypto'
import type { PresentationContent } from '@/types/cloud'

// Both file inputs and template uploads use the player's schema gate.
export const readXSlideFile = async (file: Pick<File, 'name' | 'text'>) => {
  const raw = (await file.text()).trim()
  const source = /\.pptist$/i.test(file.name) && !raw.startsWith('{') ? decrypt(raw) : raw
  const document = await readPlayerDocument(source)
  if (!document.slides.length) throw new TypeError('文稿中没有可用的幻灯片')
  return document
}

export const xslideFile = (document: PresentationContent) =>
  new Blob([JSON.stringify(document)], { type: 'application/vnd.xslide.presentation+json' })
