import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { startLocalServer } from '../local-server.mjs'
import { validateLocalImages } from '../local-images.mjs'

const picture = () => sharp({ create: { width: 12, height: 8, channels: 3, background: '#2277ff' } })
const imageUrl = (bytes, type = 'png') => `data:image/${type};base64,${bytes.toString('base64')}`

test('offline image receipts keep original bytes in local documents across restarts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-inline-'))
  const options = { dataDirectory: join(directory, 'data'), frontendDirectory: join(directory, 'ui'), port: 0 }
  let server
  t.after(async () => {
    await server?.close()
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(options.frontendDirectory)
  await mkdir(options.dataDirectory)
  await writeFile(join(options.frontendDirectory, 'index.html'), '<html><head></head></html>')
  await writeFile(join(options.dataDirectory, 'media-credential.json'), '{}')
  server = await startLocalServer(options)
  const request = async (path, method = 'GET', body, type = 'application/json') => {
    const response = await fetch(server.url + '/api/cloud/documents' + path, {
      method, body, headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': type },
    })
    return { status: response.status, ...await response.json() }
  }
  const slide = { id: 'slide', elements: [] }
  const content = { width: 1000, height: 562.5, theme: {}, slides: [slide] }
  const created = await request('', 'POST', JSON.stringify({ title: 'Offline', content }))
  const path = '/' + created.document.id
  const media = path + '/media?kind=image&filename=photo.jpeg'
  const inline = media + '&localImage=1'
  for (const format of ['png', 'jpeg', 'webp']) {
    const bytes = await picture()[format]().toBuffer()
    // pptxtojson supplies a Blob without a MIME type for WebP.
    const response = await request(inline, 'PUT', bytes, format === 'webp' ? 'application/octet-stream' : 'image/' + format)
    assert.equal(response.status, 201)
    assert.equal(response.asset, undefined)
    assert.deepEqual(response.localImage, { size: bytes.length, extension: format === 'jpeg' ? 'jpg' : format, mimeType: 'image/' + format })
    slide.elements.push({ type: 'image', src: imageUrl(bytes, format) })
  }
  slide.background = { type: 'image', image: { src: slide.elements[0].src } }
  slide.elements.push({ type: 'shape', pattern: slide.elements[1].src })
  const saved = await request(path, 'PUT', JSON.stringify({ revision: 1, content, title: 'Offline' }))
  assert.equal(saved.document.revision, 2)
  const fake = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
  assert.equal((await request(media, 'PUT', fake, 'image/png')).error, 'media_not_configured')
  assert.equal((await request(inline, 'PUT', fake, 'image/png')).error, 'invalid_image')
  assert.equal((await request(inline.replace('kind=image', 'kind=svg'), 'PUT', fake, 'image/svg+xml')).error, 'media_not_configured')
  const edited = structuredClone(content)
  edited.slides[0].elements[0].src = imageUrl(fake)
  const rejected = await request(path, 'PUT', JSON.stringify({ revision: 2, content: edited }))
  assert.equal(rejected.error, 'invalid_image')
  await server.close()
  server = await startLocalServer(options)
  const { document } = await request(path)
  assert.equal(document.revision, 2)
  assert.deepEqual(document.content.slides, content.slides)
})

test('local image validation checks content, declared type, base64, byte and pixel limits', async t => {
  const validate = src => validateLocalImages({ slides: [{ elements: [{ type: 'shape', pattern: src }] }] })
  const png = await picture().png().toBuffer()
  await assert.rejects(validate(imageUrl(png, 'jpeg')), /invalid_image/)
  await assert.rejects(validate(imageUrl(png) + '?'), /invalid_image/)
  await assert.rejects(validate(imageUrl(png.subarray(0, 45))), /invalid_image/)
  await assert.rejects(validate('data:text/html;base64,WA=='), /unsupported_media_type/)
  await assert.rejects(validate('data:image/svg+xml;base64,WA=='), /unsupported_media_type/)
  const original = process.env
  t.after(() => {
    process.env = original
  })
  process.env = { ...original, XSLIDE_MEDIA_MAX_IMAGE_BYTES: String(png.length - 1) }
  await assert.rejects(validate(imageUrl(png)), /media_too_large/)
  process.env = { ...original, XSLIDE_IMAGE_MAX_PIXELS: '64' }
  await assert.rejects(validate(imageUrl(png)), /invalid_image/)
})
