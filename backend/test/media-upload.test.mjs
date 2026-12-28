import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import sharp from 'sharp'

test('shared upload adapter sends optimized bytes and returns a usable public WebP URL', async t => {
  const uploads = new Map()
  const server = createServer(async (req, res) => {
    if (req.method === 'PUT') {
      assert.equal(req.headers['x-api-key'], 'test-media-key')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks)
      assert.equal(Number(req.headers['content-length']), body.length)
      uploads.set(req.url.replace('/api/upload/', '/'), { body, type: req.headers['content-type'] })
      res.writeHead(201, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ success: true, size: body.length }))
    }
    else {
      const asset = uploads.get(req.url)
      res.writeHead(asset ? 200 : 404, { 'Content-Type': asset?.type || 'text/plain' })
      res.end(asset?.body)
    }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise(done => server.close(done)))
  const origin = `http://127.0.0.1:${server.address().port}`
  process.env.XSLIDE_MEDIA_API_BASE = `${origin}/api`
  process.env.XSLIDE_MEDIA_PUBLIC_BASE = origin
  const { uploadRemoteMedia } = await import('../media.mjs')
  const upload = (body, kind, filename, type, mediaPrefix = 'xslide/local/test') => {
    const req = Readable.from([body])
    req.headers = { 'content-type': type, 'content-length': String(body.length) }
    return uploadRemoteMedia({ req, apiKey: 'test-media-key', mediaPrefix, requestUrl: new URL(`${origin}/upload?${new URLSearchParams({ kind, filename })}`) })
  }
  const png = await sharp({ create: { width: 3000, height: 1800, channels: 4, background: { r: 30, g: 60, b: 90, alpha: 0.5 } } }).png().toBuffer()
  const { asset } = await upload(png, 'image', '图片.png', 'image/png')
  assert.match(asset.path, /^xslide\/local\/test\//)
  assert.equal(asset.extension, 'webp')
  assert.equal(asset.mimeType, 'image/webp')
  assert.equal(asset.optimization.originalSize, png.length)
  assert.match(asset.path, /\.webp$/)
  const publicImage = await fetch(asset.publicUrl)
  assert.equal(publicImage.status, 200)
  assert.equal(publicImage.headers.get('content-type'), 'image/webp')
  const webp = Buffer.from(await publicImage.arrayBuffer())
  const metadata = await sharp(webp).metadata()
  assert.equal(metadata.width, 2560)
  assert.equal(metadata.height, 1536)
  assert.equal(metadata.hasAlpha, true)
  assert.equal(asset.size, webp.length)
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="4"/></svg>')
  const vector = await upload(svg, 'svg', 'vector.svg', 'image/svg+xml', 'pptist/local/test')
  assert.match(vector.asset.path, /^pptist\/local\/test\//)
  assert.equal(vector.asset.optimization, undefined)
  assert.equal(vector.asset.extension, 'svg')
  assert.deepEqual(Buffer.from(await (await fetch(vector.asset.publicUrl)).arrayBuffer()), svg)
})
