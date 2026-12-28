import JSZip from 'jszip'
import { CURRENT_PRESENTATION_SCHEMA_VERSION, findEmbeddedPresentationDocument } from '@xslide/presentation-core'
import type { PlayerDocument } from './types'

export { XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH } from '@xslide/presentation-core'

export const CURRENT_PLAYER_SCHEMA_VERSION = CURRENT_PRESENTATION_SCHEMA_VERSION
export const SUPPORTED_PLAYER_SCHEMA_VERSIONS = [1, 2, 3, 4, 5, CURRENT_PLAYER_SCHEMA_VERSION] as const

/** Return actionable schema errors without mutating a document. */
export const validatePlayerDocument = (input: unknown): string[] => {
  if (!input || typeof input !== 'object') return ['Presentation must be an object.']
  const document = input as Partial<PlayerDocument>
  const errors: string[] = []
  if (!Number.isFinite(document.width) || !(Number(document.width) > 0)) errors.push('Presentation width must be a positive number.')
  if (!Number.isFinite(document.height) || !(Number(document.height) > 0)) errors.push('Presentation height must be a positive number.')
  if (!Array.isArray(document.slides)) errors.push('Presentation slides must be an array.')
  else {
    document.slides.forEach((slide, index) => {
      if (!slide || typeof slide !== 'object') errors.push(`Slide ${index} must be an object.`)
      else if (!Array.isArray(slide.elements)) errors.push(`Slide ${index} elements must be an array.`)
      else {
        if (slide.hidden !== undefined && typeof slide.hidden !== 'boolean') {
          errors.push(`Slide ${index} has invalid visibility.`)
        }
        const elements = new Map(slide.elements.map(item => [item?.id, item]))
        for (const element of slide.elements) {
          if (!element || typeof element !== 'object') {
            errors.push(`Slide ${index} contains an invalid element.`)
            continue
          }
          if (element.type === 'table') {
            const padding = element.cellPadding
            if (padding !== undefined && (!Array.isArray(padding) || padding.length !== 4 ||
              padding.some(value => !Number.isFinite(value) || value < 0))) {
              errors.push(`Slide ${index} table "${element.id}" has invalid cell padding.`)
            }
            if (Array.isArray(element.data)) {
              for (const row of element.data) {
                if (!Array.isArray(row) || row.some(cell => {
                  const places = cell?.formulaDecimalPlaces
                  const height = cell?.style?.lineHeight
                  return !cell || (places !== undefined && (!Number.isInteger(places) || places < 0 || places > 5)) ||
                    (cell.formula !== undefined && typeof cell.formula !== 'string') ||
                    (height !== undefined && (!Number.isFinite(height) || height <= 0))
                })) {
                  errors.push(`Slide ${index} table "${element.id}" has invalid cells.`)
                  break
                }
              }
            }
          }
          if (element?.type === 'table' && element.rowHeights !== undefined &&
            (!Array.isArray(element.rowHeights) || element.rowHeights.some(height =>
              typeof height !== 'number' || !Number.isFinite(height) || height <= 0))) {
            errors.push(`Slide ${index} table "${element.id}" has invalid row heights.`)
          }
          if (element?.type !== 'line') continue
          for (const binding of [element.startBinding, element.endBinding]) {
            if (binding === undefined) continue
            if (!binding || typeof binding !== 'object' || typeof binding.elementId !== 'string' ||
              !['top', 'right', 'bottom', 'left'].includes(binding.anchor) ||
              elements.get(binding.elementId)?.type !== 'shape') {
              errors.push(`Slide ${index} line "${element.id}" has an invalid connection.`)
            }
          }
        }
        const animations = [
          ...(Array.isArray(slide.animationTimeline?.animations) ? slide.animationTimeline.animations : []),
          ...(Array.isArray(slide.animations) ? slide.animations : []),
        ]
        for (const animation of animations) {
          const target = animation?.target
          if (!target || target.widgetPart === undefined) continue
          const part = target.widgetPart
          const elementId = target.elementId || ('elId' in animation ? animation.elId : undefined)
          const element = elementId ? elements.get(elementId) : undefined
          if (typeof part !== 'string' || !part.trim() || part !== part.trim() || part.length > 80 ||
            !element || element.type !== 'widget' || target.groupId || target.paragraphRange ||
            target.characterRange || target.paragraphIndex !== undefined) {
            errors.push(`Slide ${index} animation "${animation.id}" has an invalid widget part target.`)
          }
        }
      }
    })
  }
  if (
    document.schemaVersion !== undefined &&
    !SUPPORTED_PLAYER_SCHEMA_VERSIONS.includes(document.schemaVersion as typeof SUPPORTED_PLAYER_SCHEMA_VERSIONS[number])
  ) {
    errors.push(`Unsupported presentation schema version: ${document.schemaVersion}.`)
  }
  return errors
}

export const assertPlayerDocument = (input: unknown): PlayerDocument => {
  const errors = validatePlayerDocument(input)
  if (errors.length) throw new TypeError(errors.join(' '))
  return input as PlayerDocument
}

/** Parse JSON text or validate an already parsed presentation document. */
export const parsePlayerDocument = (input: unknown): PlayerDocument => {
  if (typeof input !== 'string') return assertPlayerDocument(input)
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  }
  catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw new SyntaxError(`Invalid presentation JSON: ${detail}`)
  }
  return assertPlayerDocument(parsed)
}

const binaryDocumentSource = async (input: unknown) => {
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  if (
    input &&
    typeof input === 'object' &&
    'arrayBuffer' in input &&
    typeof (input as { arrayBuffer?: unknown }).arrayBuffer === 'function'
  ) {
    return new Uint8Array(await (input as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer())
  }
  return undefined
}

const isZipPackage = (bytes: Uint8Array) => bytes.length >= 4 &&
  bytes[0] === 0x50 && bytes[1] === 0x4b &&
  ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))

const readBinaryPlayerDocument = async (bytes: Uint8Array) => {
  if (!isZipPackage(bytes)) return parsePlayerDocument(new TextDecoder().decode(bytes))
  const zip = await JSZip.loadAsync(bytes)
  const embedded = findEmbeddedPresentationDocument(zip)
  if (!embedded) {
    throw new TypeError('PPTX does not contain an embedded XSlide presentation document.')
  }
  return parsePlayerDocument(await embedded.async('string'))
}

/** Read an XSlide PPTX (including legacy files), File, Blob, Response, JSON text, bytes, or an already parsed object. */
export const readPlayerDocument = async (input: unknown): Promise<PlayerDocument> => {
  const bytes = await binaryDocumentSource(input)
  if (bytes) return readBinaryPlayerDocument(bytes)
  return parsePlayerDocument(input)
}
