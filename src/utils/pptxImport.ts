import type { Element, TextInset as PptxTextInset } from 'pptxtojson'
import type { PptxSourceElementMetadata, SlideTransition } from '@xslide/presentation-core'
import type { PPTElement, TextInset, TurningMode } from '@/types/slides'

// Insets belong to the text box, so font auto-fit must not scale them.
export const importPptxTextInset = ({ t, r, b, l }: PptxTextInset, ratio: number): TextInset =>
  [t * ratio, r * ratio, b * ratio, l * ratio]

export const fitPptxPage = (width: number, height: number, canvasWidth: number, canvasHeight: number) => {
  const ratio = Math.min(canvasWidth / width, canvasHeight / height)
  return {
    ratio,
    left: (canvasWidth - width * ratio) / 2,
    top: (canvasHeight - height * ratio) / 2,
  }
}

export const scalePptxTableFonts = (container: HTMLElement, ratio: number) => {
  for (const run of container.querySelectorAll<HTMLElement>('[style]')) {
    const size = run.style.fontSize
    if (size.endsWith('pt')) run.style.fontSize = `${+(parseFloat(size) * ratio).toFixed(3)}px`
  }
}

// Office stores separate Latin and East Asian fonts. Only substitute the
// theme's body font on Chinese runs that inherited its Latin counterpart.
export const applyPptxChineseFont = (container: HTMLElement, source?: PptxSourceElementMetadata) => {
  const { latin, hans } = source?.typography || {}
  if (!hans || !latin || !/^[\p{L}\p{N} ._-]{1,64}$/u.test(hans)) return
  for (const span of container.querySelectorAll<HTMLElement>('span[style]')) {
    if (span.style.fontFamily.replace(/^['"]|['"]$/g, '') !== latin || !/\p{Script=Han}/u.test(span.textContent || '')) continue
    span.style.fontFamily = hans
  }
}

export const pptxTableColor = (source: PptxSourceElementMetadata | undefined, row: number, column: number, color?: string) => {
  if (!color || source?.typography?.explicitFills?.has(row + '/' + column)) return color
  return source?.typography?.tableTints?.get(color.toLowerCase()) || color
}

export const pptxMathFallback = (doc: Document, latex: string, text?: string) => {
  const template = doc.createElement('template')
  template.innerHTML = text || ''
  for (const element of template.content.querySelectorAll('script,style')) element.remove()
  const paragraph = doc.createElement('p')
  const parts = [template.content.textContent?.trim(), latex?.trim()].filter(Boolean)
  paragraph.textContent = parts.join(' ') || '［无法读取公式］'
  return paragraph.outerHTML
}

export type SourceAwareElement = Element & {
  pptxSource?: PptxSourceElementMetadata
}

const HORIZONTAL_ARROW_TYPES = new Set([
  'rightArrow',
  'leftArrow',
  'leftRightArrow',
])
const VERTICAL_ARROW_TYPES = new Set([
  'upArrow',
  'downArrow',
  'upDownArrow',
])
const DOUBLE_ARROW_TYPES = new Set(['leftRightArrow', 'upDownArrow'])

/**
 * pptxtojson exposes OOXML adjustment values divided by 50000. PowerPoint's
 * arrow adj1 controls shaft thickness, while adj2 is based on the short axis
 * and therefore must be converted using the imported shape aspect ratio.
 */
export const pptxArrowKeypointValues = (
  shapeType: string,
  keypoints: Record<string, number | undefined> | undefined,
  width: number,
  height: number,
): number[] | undefined => {
  const horizontal = HORIZONTAL_ARROW_TYPES.has(shapeType)
  if (!horizontal && !VERTICAL_ARROW_TYPES.has(shapeType)) return undefined

  const adj1 = Number.isFinite(keypoints?.adj1) ? keypoints!.adj1! : 1
  const defaultAdj2 = DOUBLE_ARROW_TYPES.has(shapeType) ? 0.5 : 1
  const adj2 = Number.isFinite(keypoints?.adj2) ? keypoints!.adj2! : defaultAdj2
  const axisSize = horizontal ? width : height
  const crossSize = horizontal ? height : width
  const headLength = axisSize > 0 ? adj2 * crossSize / (2 * axisSize) : 0.5
  const shaftThickness = adj1 / 2
  return [headLength, shaftThickness]
}

const sourceKindMatchesElement = (source: PptxSourceElementMetadata, element: Element) => {
  if (source.kind === 'sp' || source.kind === 'cxnSp') return element.type === 'shape' || element.type === 'text' || element.type === 'math'
  if (source.kind === 'pic') return ['image', 'video', 'audio', 'math'].includes(element.type)
  if (source.kind === 'graphicFrame') return ['table', 'chart', 'diagram'].includes(element.type)
  if (source.kind === 'grpSp') return element.type === 'group'
  return true
}

export const assignPptxElementSources = (elements: Element[], sources: PptxSourceElementMetadata[]) => {
  const parsedElements = [...elements].sort((left, right) => left.order - right.order) as SourceAwareElement[]
  const unusedSources = new Set(sources)
  const byId = new Map(sources.map(source => [source.shapeId, source]))

  // Reserve exact matches first. A source-less shape must not take another
  // element's timing target merely because PowerPoint gave both the same name.
  for (const element of parsedElements) {
    const source = byId.get(element.id)
    if (!source || !unusedSources.has(source) || !sourceKindMatchesElement(source, element)) continue
    element.pptxSource = source
    unusedSources.delete(source)
  }
  for (const element of parsedElements) {
    const parsedName = 'name' in element && typeof element.name === 'string' ? element.name : ''
    let source = element.pptxSource
    if (!source && parsedName) {
      source = [...unusedSources].find(candidate => candidate.name === parsedName && sourceKindMatchesElement(candidate, element))
    }
    if (!source) source = [...unusedSources].find(candidate => sourceKindMatchesElement(candidate, element))
    if (!source) continue

    element.pptxSource = source
    unusedSources.delete(source)
    if (element.type === 'group' && source.children?.length) {
      assignPptxElementSources(element.elements as Element[], source.children)
    }
  }
}

export const applyImportedIdentity = (element: PPTElement, imported: SourceAwareElement) => {
  const source = imported.pptxSource
  const importedName = 'name' in imported && typeof imported.name === 'string' ? imported.name : undefined
  const name = source?.name || importedName
  if (name) element.name = name
  if (!source) return

  element.source = {
    provider: source.provider,
    slideIndex: source.slideIndex,
    shapeId: source.shapeId,
    name: source.name,
    creationId: source.creationId,
  }
  if (name?.startsWith('!!')) element.morphKey = name
}

export const transitionTurningMode = (transition?: SlideTransition): TurningMode | undefined => {
  if (!transition) return undefined
  if (transition.type === 'morph') return 'morph'
  if (transition.type === 'none' || transition.type === 'cut') return 'no'
  if (transition.type === 'fade' || transition.type === 'dissolve') return 'fade'
  if (['push', 'wipe', 'cover', 'uncover', 'pull'].includes(transition.type)) {
    return transition.direction === 'l' || transition.direction === 'r' ? 'slideX' : 'slideY'
  }
  return 'fade'
}
