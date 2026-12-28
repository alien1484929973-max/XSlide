import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import {
  PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH,
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH,
  PRESENTATION_PLAYER_COMPATIBILITY,
  PRESENTATION_IMAGE_CLIP_PATHS,
  analyzePresentationCompatibility,
  analyzePresentationResources,
  assertPlayerDocument,
  getChartOption,
  parsePlayerDocument,
  readPlayerDocument,
  type PlayerDocument,
} from '../src/index'

test('compatibility contract covers every formal migration category', () => {
  const ids = new Set(PRESENTATION_PLAYER_COMPATIBILITY.map(item => item.id))
  for (const required of [
    'text-rich-html', 'fonts', 'image-effects', 'shapes', 'lines', 'tables',
    'charts', 'latex', 'media', 'groups', 'links', 'scoped-animation',
    'motion-path', 'wipe-and-effects', 'slide-transitions', 'morph', 'sanitize-html',
  ]) assert.ok(ids.has(required), `missing compatibility row: ${required}`)
  assert.equal(PRESENTATION_PLAYER_COMPATIBILITY.some(item => item.status === 'unsupported'), false)
})

test('document audit blocks unknown elements but accepts built-in Morph', () => {
  const document: PlayerDocument = {
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'slide-one',
      transition: { type: 'morph', duration: 700 },
      elements: [{ id: 'plugin', type: 'private-widget', left: 0, top: 0, width: 10, height: 10 }],
    }],
  }
  const report = analyzePresentationCompatibility(document)
  assert.equal(report.compatible, false)
  assert.deepEqual(report.issues.map(issue => issue.featureId), ['custom-element'])
})

test('unknown imported transitions use a non-blocking fade fallback', () => {
  const document: PlayerDocument = {
    width: 1000,
    height: 562.5,
    slides: [{ id: 'one', transition: { type: 'origami', duration: 500 }, elements: [] }],
  }
  const report = analyzePresentationCompatibility(document)
  assert.equal(report.compatible, true)
  assert.equal(report.issues[0].severity, 'warning')
})

test('built-in chart documents pass the element compatibility audit', () => {
  const document: PlayerDocument = {
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'chart-slide',
      elements: [{ id: 'chart', type: 'chart', left: 0, top: 0, width: 500, height: 300 }],
    }],
  }
  assert.deepEqual(analyzePresentationCompatibility(document), { compatible: true, issues: [] })
})

test('all editor chart types have a real built-in ECharts option', () => {
  for (const type of ['bar', 'column', 'line', 'area', 'pie', 'ring', 'radar', 'scatter'] as const) {
    const option = getChartOption({
      type,
      data: { labels: ['A', 'B'], legends: ['One', 'Two'], series: [[1, 2], [3, 4]] },
      themeColors: ['#5b9bd5'],
    })
    assert.ok(option, `missing chart renderer for ${type}`)
    assert.ok(option.series, `missing series for ${type}`)
  }
})

test('the standalone player covers every editor image clip shape', () => {
  assert.deepEqual(Object.keys(PRESENTATION_IMAGE_CLIP_PATHS), [
    'rect', 'snip1Rect', 'snip2DiagRect', 'roundRect', 'ellipse', 'triangle',
    'rtTriangle', 'triangleReverse', 'diamond', 'pentagon', 'hexagon',
    'heptagon', 'octagon', 'chevron', 'homePlate', 'rightArrow',
    'parallelogram', 'parallelogramReverse', 'trapezoid', 'trapezoidReverse',
  ])
})

test('schema validation accepts legacy/current documents and rejects future versions', () => {
  const base = { width: 1000, height: 562.5, slides: [{ id: 'one', elements: [] }] }
  assert.equal(assertPlayerDocument({ ...base, schemaVersion: 1 }).schemaVersion, 1)
  assert.equal(assertPlayerDocument({ ...base, schemaVersion: 2 }).schemaVersion, 2)
  assert.equal(assertPlayerDocument({ ...base, schemaVersion: 3 }).schemaVersion, 3)
  assert.equal(assertPlayerDocument({ ...base, schemaVersion: 4 }).schemaVersion, 4)
  assert.equal(assertPlayerDocument({ ...base, schemaVersion: 5 }).schemaVersion, 5)
  assert.throws(() => assertPlayerDocument({ ...base, schemaVersion: 99 }), /Unsupported presentation schema version/)
})

test('schema validates optional table row heights', () => {
  const table = { id: 'table', type: 'table', left: 0, top: 0, width: 100, height: 100, cellMinHeight: 30, data: [[], []] }
  const document = { width: 1000, height: 562.5, slides: [{ id: 'one', elements: [table] }] }
  assert.doesNotThrow(() => assertPlayerDocument(document))
  assert.doesNotThrow(() => assertPlayerDocument({ ...document, slides: [{ id: 'one', elements: [{ ...table, rowHeights: [80, 30] }] }] }))
  for (const heights of [[40, 0], [40, -1], [40, 'large'], [40, Infinity], null]) {
    assert.throws(() => assertPlayerDocument({ ...document, slides: [{ id: 'one', elements: [{ ...table, rowHeights: heights }] }] }), /invalid row heights/)
  }
})

test('schema accepts legacy lines and validates optional shape connections', () => {
  const shape = { id: 'shape', type: 'shape', left: 0, top: 0, width: 100, height: 100 }
  const line = { id: 'line', type: 'line', left: 100, top: 50, width: 2, start: [0, 0], end: [100, 0] }
  const doc = (binding?: unknown) => ({
    width: 1000, height: 562.5,
    slides: [{ id: 'one', elements: [shape, binding === undefined ? line : { ...line, startBinding: binding }] }],
  })
  assert.doesNotThrow(() => assertPlayerDocument(doc()))
  assert.doesNotThrow(() => assertPlayerDocument(doc({ elementId: 'shape', anchor: 'right' })))
  for (const binding of [null, {}, { elementId: 'shape', anchor: 'center' }, { elementId: 'missing', anchor: 'left' }]) {
    assert.throws(() => assertPlayerDocument(doc(binding)), /invalid connection/)
  }
})

test('schema validates widget animation parts and rejects mismatched targets', () => {
  const document = {
    width: 1000, height: 562.5,
    slides: [{
      id: 'one',
      elements: [{ id: 'widget', type: 'widget', left: 0, top: 0, width: 10, height: 10 }],
      animationTimeline: { version: 1, animations: [{ id: 'a', target: { elementId: 'widget', widgetPart: 'title' } }] },
    }],
  }
  assert.doesNotThrow(() => assertPlayerDocument(document))
  document.slides[0].animationTimeline.animations[0].target.widgetPart = ' '
  assert.throws(() => assertPlayerDocument(document), /invalid widget part target/)
  document.slides[0].animationTimeline.animations[0].target = { elementId: 'missing', widgetPart: 'title' }
  assert.throws(() => assertPlayerDocument(document), /invalid widget part target/)
  const legacy = {
    ...document,
    slides: [{
      id: 'one',
      elements: [{ id: 'widget', type: 'widget', left: 0, top: 0, width: 10, height: 10 }],
      animations: [{ id: 'a', elId: 'widget', target: { widgetPart: 'title' } }],
    }],
  }
  assert.doesNotThrow(() => assertPlayerDocument(legacy))
})

test('JSON text, File-like inputs, and parsed objects share one schema gate', async () => {
  const source = JSON.stringify({
    schemaVersion: 2,
    width: 1000,
    height: 562.5,
    slides: [{ id: 'one', elements: [] }],
  })
  assert.equal(parsePlayerDocument(source).slides[0].id, 'one')
  assert.equal((await readPlayerDocument(new Blob([source], { type: 'application/json' }))).schemaVersion, 2)
  assert.throws(() => parsePlayerDocument('{broken'), /Invalid presentation JSON/)
})

test('XSlide reads new and legacy embedded documents and prioritizes the current source', async () => {
  const source = JSON.stringify({
    schemaVersion: 4,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'widget-one',
        type: 'widget',
        widgetId: 'widget-stable-one',
        left: 100,
        top: 80,
        width: 320,
        height: 180,
      }],
    }],
  })
  const zip = new JSZip()
  zip.file(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH, source)
  const pptx = await zip.generateAsync({ type: 'uint8array' })

  const document = await readPlayerDocument(pptx)
  assert.equal(document.slides[0].elements[0].widgetId, 'widget-stable-one')

  assert.equal(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, 'xslide/presentation.json')
  assert.equal(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH, 'pptist/presentation.json')
  zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, source.replace('widget-stable-one', 'current'))
  const readCurrent = async () => readPlayerDocument(await zip.generateAsync({ type: 'uint8array' }))
  assert.equal((await readCurrent()).slides[0].elements[0].widgetId, 'current')
  zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, '{')
  await assert.rejects(readCurrent, /Invalid presentation JSON/)
  zip.remove(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH)
  zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, source)
  assert.equal((await readCurrent()).slides[0].elements[0].widgetId, 'widget-stable-one')

  const plainPptx = new JSZip()
  plainPptx.file('ppt/presentation.xml', '<p:presentation/>')
  const unsupported = await plainPptx.generateAsync({ type: 'uint8array' })
  await assert.rejects(() => readPlayerDocument(unsupported), /does not contain an embedded XSlide presentation/)
})

test('resource audit distinguishes portable links from session and host-relative URLs', () => {
  const document: PlayerDocument = {
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      background: { type: 'image', image: { src: 'https://media.example.test/background.png' } },
      elements: [
        { id: 'image', type: 'image', left: 0, top: 0, width: 100, height: 100, src: '/images/photo.png' },
        { id: 'video', type: 'video', left: 0, top: 0, width: 100, height: 100, src: 'blob:session-video' },
      ],
    }],
  }
  const strict = analyzePresentationResources(document)
  assert.equal(strict.portable, false)
  assert.deepEqual(strict.issues.map(issue => issue.code), ['relative', 'session-url'])

  document.slides[0].elements[1].src = 'https://media.example.test/video.mp4'
  const based = analyzePresentationResources(document, { baseUrl: 'https://cdn.example.test/decks/demo.json' })
  assert.equal(based.portable, true)
  assert.equal(based.resources.find(resource => resource.elementId === 'image')?.resolvedUrl, 'https://cdn.example.test/images/photo.png')
})

test('v6 validates optional slide visibility, cell padding, precision and line spacing', () => {
  const document = (hidden: unknown, cellPadding: unknown, cell: unknown) => ({
    schemaVersion: 6, width: 100, height: 50,
    slides: [{ id: 'one', hidden, elements: [{ type: 'table', id: 't', cellPadding, data: [[cell]] }] }],
  })
  assert.doesNotThrow(() => assertPlayerDocument(document(true, [0, 0, 0, 0], { formulaDecimalPlaces: 0 })))
  assert.throws(() => assertPlayerDocument(document('false', undefined, {})), /visibility/)
  assert.throws(() => assertPlayerDocument(document(false, [1, 1, -1, 1], {})), /padding/)
  for (const cell of [{ formulaDecimalPlaces: 6 }, { formula: 4 }, { style: { lineHeight: Infinity } }]) {
    assert.throws(() => assertPlayerDocument(document(false, undefined, cell)), /invalid cells/)
  }
})
