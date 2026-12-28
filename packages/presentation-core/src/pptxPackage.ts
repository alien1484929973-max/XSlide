import type JSZip from 'jszip'

export const XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH = 'xslide/presentation.json' as const
export const XSLIDE_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE = 'application/vnd.xslide.presentation+json' as const
export const XSLIDE_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP = 'https://xslide.dev/relationships/presentation' as const

// Keep the original literal values for consumers inspecting older packages.
export const PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH = 'pptist/presentation.json' as const
export const PPTIST_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE = 'application/vnd.pptist.presentation+json' as const
export const PPTIST_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP = 'https://pptist.dev/relationships/presentation' as const

// An invalid current part must not silently restore a stale legacy snapshot.
export const findEmbeddedPresentationDocument = (zip: JSZip) =>
  zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH) ?? zip.file(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH)

const isPresentationPart = (path?: string) => {
  const target = path?.replace(/^(?:\.\/|\/)/, '')
  return target === XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH || target === PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH
}

const appendDeclaration = (xml: string, root: 'Types' | 'Relationships', entry: string) => {
  // Office writers can use either a default namespace or a prefixed one.
  const opening = new RegExp(`<([\\w.-]+:)?${root}\\b[^>]*>`).exec(xml)
  if (!opening) return xml
  const prefix = opening[1] || ''
  const closing = `</${prefix}${root}>`
  const child = `<${prefix}${entry}/>`
  if (opening[0].endsWith('/>')) return xml.replace(opening[0], `${opening[0].slice(0, -2)}>${child}${closing}`)
  return xml.replace(closing, `${child}${closing}`)
}

// Both OPC declarations are empty elements. Replace only entries for our two
// part names, retaining other package relationships and content types verbatim.
export const writePptxEmbeddedDocumentContentType = (xml: string) => {
  const cleaned = xml.replace(/<(?:[\w.-]+:)?Override\b[^>]*(?:\/>|>\s*<\/(?:[\w.-]+:)?Override>)/g, tag =>
    isPresentationPart(/\bPartName\s*=\s*["']([^"']+)["']/.exec(tag)?.[1]) ? '' : tag)
  const override = `Override PartName="/${XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH}" ContentType="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE}"`
  return appendDeclaration(cleaned, 'Types', override)
}

export const writePptxEmbeddedDocumentRelationship = (xml: string) => {
  const cleaned = xml.replace(/<(?:[\w.-]+:)?Relationship\b[^>]*(?:\/>|>\s*<\/(?:[\w.-]+:)?Relationship>)/g, tag => {
    if (/\bTargetMode\s*=\s*["']External["']/.test(tag)) return tag
    return isPresentationPart(/\bTarget\s*=\s*["']([^"']+)["']/.exec(tag)?.[1]) ? '' : tag
  })
  const ids = Array.from(cleaned.matchAll(/\bId\s*=\s*["']rId(\d+)["']/g), match => Number(match[1]))
  const relationshipId = `rId${Math.max(0, ...ids) + 1}`
  const relationship = `Relationship Id="${relationshipId}" Type="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP}" Target="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH}"`
  return appendDeclaration(cleaned, 'Relationships', relationship)
}

export const embedXSlidePresentationDocument = async (zip: JSZip, presentation: unknown) => {
  zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, JSON.stringify(presentation))
  zip.remove(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH)
  const contentTypes = zip.file('[Content_Types].xml')
  if (contentTypes) {
    zip.file('[Content_Types].xml', writePptxEmbeddedDocumentContentType(await contentTypes.async('string')))
  }
  const relationships = zip.file('_rels/.rels')
  if (relationships) {
    zip.file('_rels/.rels', writePptxEmbeddedDocumentRelationship(await relationships.async('string')))
  }
}

/** @deprecated Use embedXSlidePresentationDocument. Both names write one XSlide source part. */
export const embedPptistPresentationDocument = embedXSlidePresentationDocument
