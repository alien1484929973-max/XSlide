import { CURRENT_PRESENTATION_SCHEMA_VERSION } from './types'

export interface PresentationDocument<TSlide = unknown, TTheme = unknown> {
  schemaVersion: typeof CURRENT_PRESENTATION_SCHEMA_VERSION
  title: string
  width: number
  height: number
  theme: TTheme
  slides: TSlide[]
  lastSlideIndex: number
}

export interface PresentationDefaults<TSlide, TTheme> {
  title: string
  width: number
  height: number
  theme: TTheme
  slides: TSlide[]
}

type UnknownRecord = Record<string, unknown>

const isRecord = (value: unknown): value is UnknownRecord => !!value && typeof value === 'object'

const migrateElement = (element: unknown) => {
  if (!isRecord(element)) return element
  if (element.type === 'shape' && element.pathFormula === 'roundMessage' && element.keypoints === undefined) {
    return { ...element, keypoints: [0.5, 0.2] }
  }
  if (element.type !== 'widget') return element
  const scroll = isRecord(element.widgetScroll) ? element.widgetScroll : undefined
  if (scroll?.scrollbar === 'hidden' || scroll?.scrollbar === 'auto') return element
  return {
    ...element,
    widgetScroll: scroll
      ? { ...scroll, scrollbar: 'hidden' }
      : { mode: 'fit', overscroll: 'contain', scrollbar: 'hidden' },
  }
}

const migrateSlide = <TSlide>(slide: TSlide): TSlide => {
  if (!isRecord(slide) || !Array.isArray(slide.elements)) return slide
  let updated: unknown[] | undefined
  for (const [index, element] of slide.elements.entries()) {
    const next = migrateElement(element)
    if (next !== element) {
      updated ??= slide.elements.slice()
      updated[index] = next
    }
  }
  return updated ? { ...slide, elements: updated } : slide
}

const positiveSize = (value: unknown, fallback: number) => {
  const size = Number(value)
  return Number.isFinite(size) && size > 0 ? size : fallback
}

/** Upgrade legacy cloud/editor documents without coupling the schema to Vue. */
export const migratePresentationDocument = <TSlide, TTheme>(
  input: unknown,
  defaults: PresentationDefaults<TSlide, TTheme>,
): PresentationDocument<TSlide, TTheme> => {
  const source = input && typeof input === 'object'
    ? input as Partial<PresentationDocument<TSlide, TTheme>>
    : {}
  if (Number(source.schemaVersion) > CURRENT_PRESENTATION_SCHEMA_VERSION) {
    throw new TypeError('文稿来自更高版本，请升级编辑器后重试')
  }
  const width = positiveSize(source.width, defaults.width)
  const height = positiveSize(source.height, defaults.height)
  const sourceSlides = Array.isArray(source.slides) && source.slides.length ? source.slides : defaults.slides
  // Version 5 adds an optional widgetPart target. Its absence already means
  // the whole element, so old animation targets are deliberately left intact.
  // Tables without rowHeights use cellMinHeight; lines without bindings remain
  // independent, preserving the geometry of documents created before version 5.
  // v6 leaves absent hidden/spacing/formula fields untouched. Their defaults
  // are visible slides and the legacy table layout without recalculation.
  const slides = sourceSlides.map(migrateSlide)

  return {
    schemaVersion: CURRENT_PRESENTATION_SCHEMA_VERSION,
    title: source.title || defaults.title,
    width,
    height,
    theme: source.theme || defaults.theme,
    slides,
    lastSlideIndex: Math.min(
      Math.max(Math.trunc(Number(source.lastSlideIndex)) || 0, 0),
      Math.max(slides.length - 1, 0),
    ),
  }
}
