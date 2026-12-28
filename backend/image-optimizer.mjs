import sharp from 'sharp'
import { envValue } from './env.mjs'

const boundedInteger = (value, fallback, min, max) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback
}

const imageError = cause => {
  const error = new Error('invalid_image')
  error.status = 415
  error.cause = cause
  return error
}

// Work on the upload bytes, so browser imports and agent uploads use the same policy.
// Animated originals stay intact: silently flattening a GIF would change the slide.
export const optimizeImageUpload = async (input, options = {}) => {
  const maxDimension = boundedInteger(options.maxDimension ?? envValue('IMAGE_MAX_DIMENSION'), 2560, 256, 8192)
  const quality = boundedInteger(options.quality ?? envValue('IMAGE_WEBP_QUALITY'), 84, 1, 100)
  const maxPixels = boundedInteger(options.maxPixels ?? envValue('IMAGE_MAX_PIXELS'), 40_000_000, 1, 100_000_000)
  // The existing media endpoint accepts BMP, which libvips cannot decode. Keep a
  // bounded BMP intact instead of turning a previously valid upload into an error.
  if (input.length >= 26 && input.toString('ascii', 0, 2) === 'BM') {
    const header = input.readUInt32LE(14)
    const core = header === 12
    const width = core ? input.readUInt16LE(18) : input.readInt32LE(18)
    const height = core ? input.readUInt16LE(20) : Math.abs(input.readInt32LE(22))
    const offset = input.readUInt32LE(10)
    if ((!core && header < 40) || offset < 14 + header || offset >= input.length || width <= 0 || height <= 0 || width * height > maxPixels) throw imageError()
    return {
      body: input, extension: 'bmp', contentType: 'image/bmp',
      optimization: { converted: false, reason: 'original_bmp', originalSize: input.length, size: input.length, width, height },
    }
  }
  let metadata
  try {
    metadata = await sharp(input, { limitInputPixels: maxPixels, failOn: 'error' }).metadata()
  }
  catch (cause) {
    throw imageError(cause)
  }
  const types = { jpeg: ['jpg', 'image/jpeg'], png: ['png', 'image/png'], webp: ['webp', 'image/webp'], gif: ['gif', 'image/gif'], heif: ['avif', 'image/avif'] }
  const type = types[metadata.format]
  if (!type || !metadata.width || !metadata.height) throw imageError()
  const originalSize = input.length
  const unchanged = reason => ({
    body: input,
    extension: type[0],
    contentType: type[1],
    optimization: { converted: false, reason, originalSize, size: originalSize, width: metadata.width, height: metadata.pageHeight || metadata.height },
  })
  if ((metadata.pages || 1) > 1) return unchanged('animated_original')
  if (metadata.format === 'webp' && Math.max(metadata.width, metadata.height) <= maxDimension) return unchanged('already_webp')
  try {
    const { data, info } = await sharp(input, { limitInputPixels: maxPixels, failOn: 'error' })
      .rotate()
      .resize({ width: maxDimension, height: maxDimension, fit: 'inside', withoutEnlargement: true })
      .webp({ quality, alphaQuality: 100, effort: 4 })
      .toBuffer({ resolveWithObject: true })
    return {
      body: data,
      extension: 'webp',
      contentType: 'image/webp',
      optimization: { converted: true, originalSize, size: data.length, width: info.width, height: info.height },
    }
  }
  catch (cause) {
    throw imageError(cause)
  }
}

export const readSizedUpload = async (source, maxBytes, expectedBytes) => {
  const chunks = []
  let size = 0
  for await (const chunk of source) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > maxBytes) {
      const error = new Error('media_too_large')
      error.status = 413
      throw error
    }
    chunks.push(bytes)
  }
  if (expectedBytes !== undefined && size !== expectedBytes) {
    const error = new Error('content_length_mismatch')
    error.status = 400
    throw error
  }
  return Buffer.concat(chunks)
}
