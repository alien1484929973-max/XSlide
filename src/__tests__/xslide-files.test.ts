import assert from 'node:assert/strict'
import test from 'node:test'
import { readPlayerDocument } from 'xslide-presentation-player'
import { isDiscardedSnapshot } from '../configs/storage'
import { encrypt } from '../utils/crypto'
import { readXSlideFile, xslideFile } from '../utils/xslideFile'
import { parseTemplateSlides, readTemplateStream } from '../utils/aiTemplateStream'
import { createBlankPresentation } from '../utils/presentation'

test('native .xslide file reads in editor and standalone player without a second format', async () => {
  const source = createBlankPresentation('小小科学家')
  source.slides.push({ id: 'extra', hidden: true, elements: [] })
  const file = new File([xslideFile(source)], '课堂.XSLIDE')
  assert.deepEqual(await readXSlideFile(file), source)
  assert.deepEqual(await readPlayerDocument(file), source)
})

test('legacy .pptist remains importable, malformed and unsupported sources are rejected', async () => {
  const source = createBlankPresentation('上学期')
  const legacy = { ...source, schemaVersion: 5 }
  const encoded = encrypt(JSON.stringify(legacy))
  assert.deepEqual(await readXSlideFile(new File([encoded], 'old.PPTIST')), legacy)
  for (const raw of ['bad', JSON.stringify({ ...source, slides: [] }), JSON.stringify({ ...source, schemaVersion: 77 })]) {
    await assert.rejects(readXSlideFile(new File([raw], 'bad.xslide')))
  }
  await assert.rejects(readXSlideFile(new File(['broken'], 'bad.pptist')))
})

test('template output survives split UTF-8, split JSONL, fences and an unterminated final line', async () => {
  const data = [{ type: 'cover', data: { title: '水的三态', text: '课堂' } }, { type: 'end' }]
  const text = ['```jsonl', ...data.map(item => JSON.stringify(item)), '```'].join('\r\n')
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  assert.deepEqual(parseTemplateSlides(await readTemplateStream(response)), data)
  assert.throws(() => parseTemplateSlides(''))
  assert.throws(() => parseTemplateSlides('{"type":"end"}\n{"type":"content"}'))
  await assert.rejects(readTemplateStream(new Response('unavailable', { status: 503 })))
})
test('snapshot cleanup only targets matching XSlide sessions including IDs with underscores', () => {
  const now = 1767100000000
  const closed = new Set(['ab_CD-1234'])
  assert.equal(isDiscardedSnapshot(`XSlide_ab_CD-1234_${now}`, closed, now), true)
  assert.equal(isDiscardedSnapshot(`XSlide_live123456_${now}`, closed, now), false)
  assert.equal(isDiscardedSnapshot(`PPTist_ab_CD-1234_${now}`, closed, now), false)
  assert.equal(isDiscardedSnapshot(`otherXSlide_ab_CD-1234_${now}`, closed, now), false)
  assert.equal(isDiscardedSnapshot('XSlide_user_documents', closed, now), false)
})
