import sharp from 'sharp'
import { envValue } from './env.mjs'
import { readSizedUpload } from './image-optimizer.mjs'

const error = (code = 'invalid_image', status = 415) => Object.assign(new Error(code), { status })
const limit = (key, fallback, ceiling) => {
  const value = Number(envValue(key))
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, ceiling) : fallback
}
const maxBytes = () => limit('MEDIA_MAX_IMAGE_BYTES', 25 * 1024 * 1024, 25 * 1024 * 1024)

// Reject non-raster payloads before choosing a decoder. The PPTX parser may
// supply application/octet-stream for WebP, so a filename alone is insufficient.
const rasterFormat = bytes => {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'jpeg'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  throw error()
}

const inspect = async (bytes, declared) => {
  const format = rasterFormat(bytes)
  const mimeType = `image/${format}`
  if (declared && declared !== 'application/octet-stream' && declared !== mimeType) throw error()
  const limitInputPixels = limit('IMAGE_MAX_PIXELS', 40_000_000, 100_000_000)
  try {
    const image = sharp(bytes, { limitInputPixels, failOn: 'warning' })
    const metadata = await image.metadata()
    if (metadata.format !== format || (metadata.pages || 1) > 1) throw error()
    // A valid header alone does not establish that the image can be decoded.
    await image.resize(1, 1).raw().toBuffer()
  }
  catch {
    throw error()
  }
  return { mimeType, extension: format === 'jpeg' ? 'jpg' : format, size: bytes.length }
}

// Only return a receipt. The editor still has the original, immutable Blob.
export const inspectLocalImage = async req => {
  const size = Number(req.headers['content-length'])
  if (!Number.isSafeInteger(size) || size <= 0) throw error('content_length_required', 411)
  if (size > maxBytes()) throw error('media_too_large', 413)
  const bytes = await readSizedUpload(req, maxBytes(), size)
  return inspect(bytes, req.headers['content-type']?.split(';')[0].trim().toLowerCase())
}

const imageSources = content => {
  const sources = new Set()
  const add = src => {
    if (typeof src === 'string' && /^data:/i.test(src)) sources.add(src)
  }
  for (const slide of content?.slides || []) {
    if (slide.background?.type === 'image') add(slide.background.image?.src)
    for (const element of slide.elements) {
      if (element?.type === 'image') add(element.src)
      if (element?.type === 'shape') add(element.pattern)
    }
  }
  return sources
}

// A native file can introduce new inline images without a media upload. Check
// those bytes too, and avoid decoding unchanged images again on every save.
export const validateLocalImages = async (content, previous) => {
  const existing = imageSources(previous)
  for (const src of imageSources(content)) {
    if (existing.has(src)) continue
    const header = /^data:(image\/(?:png|jpeg|webp));base64,/.exec(src)
    if (!header) throw error('unsupported_media_type')
    const encoded = src.slice(header[0].length)
    if (encoded.length > 4 * Math.ceil(maxBytes() / 3)) throw error('media_too_large', 413)
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.length > maxBytes()) throw error('media_too_large', 413)
    if (bytes.toString('base64') !== encoded) throw error()
    await inspect(bytes, header[1])
  }
}
