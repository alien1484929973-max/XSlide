import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import sharp from 'sharp'
import { optimizeImageUpload, readSizedUpload } from '../image-optimizer.mjs'
import { createLocalDocumentStore } from '../local-documents.mjs'
import { createAgentBridge } from '../agent-bridge.mjs'
import { startLocalServer } from '../local-server.mjs'

const presentation = () => ({ schemaVersion: 5, title: 'Test', width: 1000, height: 562.5, theme: { themeColors: ['#123456'] }, slides: [{ id: 'slide', elements: [] }], lastSlideIndex: 0 })

test('local document saves persist and only one concurrent revision wins', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-documents-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = await createLocalDocumentStore(directory)
  const first = await store.create('Test', presentation())
  const results = await Promise.allSettled([
    store.save(first.id, 'A', first.content, 1),
    store.save(first.id, 'B', first.content, 1),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.message, 'version_conflict')
  const reopened = await createLocalDocumentStore(directory)
  assert.equal((await reopened.get(first.id)).revision, 2)
  assert.equal((await reopened.list())[0].title, 'A')
  await assert.rejects(() => reopened.get('../../secrets'), /not_found/)
  await reopened.remove(first.id)
  assert.deepEqual(await reopened.list(), [])
  assert.ok(JSON.parse(await readFile(join(directory, `${first.id}.json`), 'utf8')).deletedAt)
})

test('image optimization produces bounded WebP and preserves alpha', async () => {
  const input = await sharp({ create: { width: 3000, height: 1800, channels: 4, background: { r: 50, g: 100, b: 150, alpha: 0.4 } } }).png().toBuffer()
  const result = await optimizeImageUpload(input)
  const metadata = await sharp(result.body).metadata()
  assert.equal(result.contentType, 'image/webp')
  assert.equal(metadata.width, 2560)
  assert.equal(metadata.height, 1536)
  assert.equal(metadata.hasAlpha, true)
  assert.equal(result.optimization.originalSize, input.length)
  assert.ok(result.body.length < input.length)
  const existing = await optimizeImageUpload(result.body)
  assert.equal(existing.optimization.reason, 'already_webp')
  assert.deepEqual(existing.body, result.body)
  await assert.rejects(() => optimizeImageUpload(Buffer.from('not an image')), /invalid_image/)
  await assert.rejects(() => optimizeImageUpload(input, { maxPixels: 1000 }), /invalid_image/)
  await assert.rejects(() => readSizedUpload([Buffer.alloc(5)], 4), /media_too_large/)
  await assert.rejects(() => readSizedUpload([Buffer.alloc(5)], 6, 6), /content_length_mismatch/)
})

test('animated GIF bytes survive optimization unchanged', async () => {
  const frame = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  const imageOffset = frame.indexOf(0x21, 13)
  const animated = Buffer.concat([frame.subarray(0, frame.length - 1), frame.subarray(imageOffset)])
  assert.equal((await sharp(animated, { animated: true }).metadata()).pages, 2)
  const optimized = await optimizeImageUpload(animated)
  assert.equal(optimized.optimization.reason, 'animated_original')
  assert.deepEqual(optimized.body, animated)
})

test('BMP uploads remain compatible without libvips decoding support', async () => {
  const bmp = Buffer.alloc(58)
  bmp.write('BM')
  bmp.writeUInt32LE(58, 2)
  bmp.writeUInt32LE(54, 10)
  bmp.writeUInt32LE(40, 14)
  bmp.writeInt32LE(1, 18)
  bmp.writeInt32LE(1, 22)
  bmp.writeUInt16LE(1, 26)
  bmp.writeUInt16LE(24, 28)
  bmp.writeUInt32LE(4, 34)
  const optimized = await optimizeImageUpload(bmp)
  assert.equal(optimized.contentType, 'image/bmp')
  assert.equal(optimized.optimization.reason, 'original_bmp')
  assert.deepEqual(optimized.body, bmp)
  bmp.writeInt32LE(10000, 18)
  bmp.writeInt32LE(10000, 22)
  await assert.rejects(() => optimizeImageUpload(bmp), /invalid_image/)
})

test('agent requests dispatch once, deduplicate retries and retain receipts', async t => {
  const bridge = createAgentBridge({ pollTimeoutMs: 30, commandTimeoutMs: 500 })
  t.after(() => bridge.close())
  const editorId = randomUUID()
  const poll = bridge.poll(editorId)
  const requestId = randomUUID()
  const first = bridge.dispatch({ command: 'apply', params: { operations: [] }, requestId })
  const duplicate = bridge.dispatch({ command: 'apply', params: { operations: [] }, requestId })
  assert.equal(first, duplicate)
  const command = await poll
  assert.equal(command.requestId, requestId)
  bridge.complete(editorId, requestId, { ok: true, result: { changed: true } })
  assert.equal((await first).result.changed, true)
  assert.equal(bridge.receipt(requestId).status, 'completed')
  assert.throws(() => bridge.dispatch({ command: 'apply', params: {}, requestId }), /request_id_reused/)
  assert.equal(await bridge.poll(editorId), null)
})

test('ambiguous editors, timeout and late results never resend a mutation', async t => {
  const bridge = createAgentBridge({ pollTimeoutMs: 15, commandTimeoutMs: 40 })
  t.after(() => bridge.close())
  const one = randomUUID()
  const two = randomUUID()
  await bridge.poll(one)
  await bridge.poll(two)
  assert.throws(() => bridge.dispatch({ command: 'apply' }), /multiple_editors_specify_editor_id/)
  const requestId = randomUUID()
  const result = bridge.dispatch({ command: 'apply', editorId: one, requestId })
  const received = await bridge.poll(one)
  assert.equal(received.requestId, requestId)
  assert.equal((await result).outcome, 'unknown')
  assert.equal(await bridge.poll(one), null)
  bridge.complete(one, requestId, { ok: true, result: 'late result' })
  assert.equal(bridge.receipt(requestId).result, 'late result')
})

test('closing a browser poll removes its editor immediately', async () => {
  const bridge = createAgentBridge()
  const controller = new AbortController()
  const poll = bridge.poll(randomUUID(), controller.signal)
  assert.equal(bridge.status().editors.length, 1)
  controller.abort()
  assert.equal(await poll, null)
  assert.equal(bridge.status().editors.length, 0)
  bridge.close()
})

test('local HTTP runtime rejects foreign origins, missing agent tokens and path traversal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-http-'))
  const frontendDirectory = join(directory, 'frontend')
  await mkdir(frontendDirectory)
  await writeFile(join(frontendDirectory, 'index.html'), '<html><head></head><body>Editor</body></html>')
  const server = await startLocalServer({ dataDirectory: join(directory, 'data'), frontendDirectory, port: 0 })
  t.after(async () => {
    await server.close(); await rm(directory, { recursive: true, force: true })
  })
  const request = (path, init) => fetch(`${server.url}${path}`, init)
  const authorization = { Authorization: `Bearer ${server.token}` }
  const standalone = await request('/')
  assert.equal(standalone.headers.get('content-security-policy'), "frame-ancestors 'none'")
  const embedded = await request('/?embed=xclass')
  assert.match(embedded.headers.get('content-security-policy'), /^frame-ancestors https:\/\/tea\.kjxs\.site /)
  const html = await standalone.text()
  assert.match(html, /name="xslide-mode" content="local"/)
  assert.match(html, /name="pptist-mode" content="local"/)
  assert.equal((await request('/api/agent/health')).status, 401)
  assert.equal((await request('/api/agent/health', { headers: { ...authorization, Origin: 'https://evil.example' } })).status, 403)
  const foreignHostStatus = await new Promise((done, reject) => {
    const req = httpRequest(`${server.url}/api/agent/health`, { headers: { ...authorization, Host: 'evil.example' } }, res => {
      res.resume(); done(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(foreignHostStatus, 403)
  const me = await request('/api/cloud/auth/me')
  const cookie = me.headers.get('set-cookie').split(';', 1)[0]
  assert.equal((await request('/api/agent/bootstrap', { headers: { Cookie: cookie } })).status, 200)
  assert.equal((await request('/api/agent/commands', { method: 'POST', headers: { Cookie: cookie, Origin: server.url, 'Content-Type': 'application/json' }, body: '{}' })).status, 401)
  const created = await request('/api/cloud/documents', { method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Local', content: presentation() }) })
  assert.equal(created.status, 201)
  const { document } = await created.json()
  assert.equal(document.slideCount, 1)
  assert.equal((await (await request('/api/cloud/documents', { headers: authorization })).json()).documents[0].id, document.id)
  const path = '/api/cloud/documents/' + document.id
  const copy = await (await request(path + '/duplicate', { method: 'POST', headers: authorization })).json()
  assert.notEqual(copy.document.id, document.id)
  assert.equal(copy.document.slideCount, 1)
  assert.equal(copy.document.content.title, copy.document.title)
  const content = presentation()
  content.slides.push({ id: 'second', elements: [] })
  const updated = await (await request(path, {
    method: 'PUT',
    headers: { ...authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...document, content }),
  })).json()
  assert.equal(updated.document.slideCount, 2)
  assert.equal('content' in updated.document, false)
  const runtime = JSON.parse(await readFile(server.runtimePath, 'utf8'))
  assert.equal(runtime.url, server.url)
  assert.equal(runtime.protocolVersion, 1)
})
