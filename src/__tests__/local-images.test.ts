import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { assertLocalPresentationSize, materializePresentationMedia, MediaUploadError, mediaUploadErrorMessage } from '../services/media'
import { createBlankPresentation } from '../utils/presentation'
import { preloadExportImages } from '../utils/exportImage'

test('local raster images survive repeated saves and PPTX preparation without uploading or downloading', async t => {
  const original = globalThis.document
  const { document } = new Window()
  Object.assign(globalThis, { document })
  t.after(() => {
    Object.assign(globalThis, { document: original })
  })
  document.head.innerHTML = '<meta name="xslide-mode" content="local">'
  const content = createBlankPresentation()
  const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgYGAAAAAEAAGjChXjAAAAAElFTkSuQmCC'
  content.slides[0].background = { type: 'image', image: { src, size: 'cover' } }
  content.slides[0].elements.push({
    id: 'pic', type: 'image', src, left: 0, top: 0, width: 100, height: 100, rotate: 0, fixedRatio: true,
  })
  const before = structuredClone(content)
  assert.equal(await materializePresentationMedia('local', content), 0)
  assert.equal(await materializePresentationMedia('local', content), 0)
  assert.deepEqual(content, before)
  assert.equal((await preloadExportImages([src])).get(src), src)

  const note = '图'.repeat(512 * 1024)
  const pages = Array.from({ length: 34 }, (_, index) => ({ id: String(index), elements: [], remark: note }))
  assert.throws(() => assertLocalPresentationSize(pages), error =>
    error instanceof MediaUploadError && error.status === 413 && mediaUploadErrorMessage(error).includes('50 MiB'))
  document.head.innerHTML = ''
  assert.doesNotThrow(() => assertLocalPresentationSize(pages))
})
