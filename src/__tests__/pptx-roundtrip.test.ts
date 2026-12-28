import assert from 'node:assert/strict'
import test from 'node:test'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { Window } from 'happy-dom'
import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
// Node resolves the UMD "main" by default. Exercise the ESM entry used by Vite.
import { parse } from 'pptxtojson/dist/index.js'
import { CURRENT_PRESENTATION_SCHEMA_VERSION, parsePptxImportMetadata } from '@pptist/presentation-core'
import { getChartOption } from '../../packages/presentation-player/src/chart'
import { readPlayerDocument } from '../../packages/presentation-player/src/schema'
import { exportPptxTextMargin, postProcessPptxExport, pptistPptxObjectName, renderPptxChartImage } from '../utils/pptxExport'
import {
  assignPptxElementSources,
  fitPptxPage,
  importPptxTextInset,
  pptxMathFallback,
  scalePptxTableFonts,
  type SourceAwareElement,
} from '../utils/pptxImport'
import type { PPTChartElement, TextInset } from '../types/slides'

test('PPTX keeps static funnel artwork, timing and external edits separate from the editable source', async t => {
  const { DOMParser: originalParser, XMLSerializer: originalSerializer } = globalThis
  const restore = () => {
    Object.assign(globalThis, { DOMParser: originalParser, XMLSerializer: originalSerializer })
  }
  t.after(restore)
  Object.assign(globalThis, { DOMParser, XMLSerializer })
  const chart: PPTChartElement = {
    type: 'chart', id: 'chart', width: 420, height: 240, top: 0, left: 0, rotate: 0,
    chartType: 'funnel', themeColors: ['#ff8800', '#227788'], fill: '#eeffff',
    data: { labels: ['作答', '答对'], legends: ['人数'], series: [[42, 31]] },
  }
  const option = getChartOption({ type: chart.chartType, data: chart.data, themeColors: chart.themeColors })
  assert.ok(option)
  const deck = new PptxGenJS()
  const slide = deck.addSlide()
  slide.hidden = true
  slide.addImage({
    objectName: pptistPptxObjectName(chart.id), data: renderPptxChartImage(chart, option),
    x: 0, y: 0, w: 4.2, h: 2.4,
  })
  const inset: TextInset = [4, 0, 12, 8]
  const ratio = 96 / 72
  slide.addText('原始题目', { margin: exportPptxTextMargin(inset, ratio), x: 0, y: 4, w: 4, h: 1 })
  const content = await deck.write({ outputType: 'arraybuffer' })
  assert.ok(content instanceof ArrayBuffer)
  const packaged = await postProcessPptxExport(content, {
    schemaVersion: CURRENT_PRESENTATION_SCHEMA_VERSION, title: '统计', lastSlideIndex: 0, width: 1000, height: 562.5,
    theme: {
      fontColor: '#111', fontName: '', themeColors: [], backgroundColor: '#fff', outline: {},
      shadow: { h: 0, v: 0, color: '#000', blur: 0 },
    },
    slides: [{
      id: 'results', hidden: true, elements: [chart],
      animations: [{ id: 'fade', type: 'in', effect: 'fadeIn', trigger: 'click', duration: 450, elId: chart.id }],
    }],
  })
  const zip = await JSZip.loadAsync(await packaged.arrayBuffer())
  const svg = await zip.file(/\.svg$/)[0].async('string')
  assert.match(svg, /作答 42/)
  assert.match(svg, /答对 31/)
  assert.match(svg, /#eeffff/)
  assert.equal(zip.file(/ppt\/charts\/chart\d+\.xml$/).length, 0)
  const path = 'ppt/slides/slide1.xml'
  const xml = await zip.file(path)!.async('string')
  zip.file(path, xml.replace('原始题目', '外部修改').replace('show="0"', 'show="1"'))
  const edited = await zip.generateAsync({ type: 'arraybuffer' })
  const original = await readPlayerDocument(edited)
  assert.equal(original.slides[0].hidden, true)
  assert.deepEqual(original.slides[0].elements[0], chart)
  const beforeEdit = await parsePptxImportMetadata(await packaged.arrayBuffer())
  assert.equal(beforeEdit.slides[0].hidden, true)
  const metadata = await parsePptxImportMetadata(edited)
  assert.equal(metadata.hasEmbeddedSource, true)
  assert.equal(metadata.slides[0].hidden, undefined)
  const picture = metadata.slides[0].sourceElements.find(item => item.name === 'pptist:chart')
  assert.equal(picture?.kind, 'pic')
  assert.equal(metadata.slides[0].animationTimeline?.animations[0].target.sourceShapeId, picture?.shapeId)
  // xmldom is XML-only. Let the Office parser use its Node HTML fallback.
  restore()
  const office = await parse(edited, { imageMode: 'none' })
  const text = office.slides[0].elements.find((element: { content?: string }) => element.content?.includes('外部修改'))
  assert.ok(text?.textInset)
  assert.deepEqual(importPptxTextInset(text.textInset, ratio), inset)
})

test('PPTX table runs respect a custom import ratio and missing formula images keep safe text', async () => {
  const window = new Window()
  try {
    const doc = window.document as unknown as Document
    const container = doc.createElement('div')
    container.innerHTML = '<p><span style="font-size:12.5pt">A</span><span style="font-size:8pt">B</span><span style="font-size:9px">C</span></p>'
    scalePptxTableFonts(container, 1.12)
    assert.deepEqual(Array.from(container.querySelectorAll('span'), node => node.style.fontSize), ['14px', '8.96px', '9px'])
    assert.equal(pptxMathFallback(doc, 'a < b & c', '<p>求解</p>'), '<p>求解 a &lt; b &amp; c</p>')
    assert.equal(pptxMathFallback(doc, '', '<script>bad()</script>'), '<p>［无法读取公式］</p>')
  }
  finally {
    await window.happyDOM.abort()
  }
})

test('PPTX appends fit inside a differently sized canvas without stretching', () => {
  assert.deepEqual(fitPptxPage(720, 540, 1000, 562.5), { ratio: 562.5 / 540, left: 125, top: 0 })
  assert.deepEqual(fitPptxPage(960, 540, 800, 600), { ratio: 800 / 960, left: 0, top: 75 })
})

test('PPTX timing uses local shape IDs before matching duplicate names or missing IDs', () => {
  const elements = ['', '6', '4'].map((id, order) => ({ id, order, type: 'shape', name: '矩形' } as SourceAwareElement))
  assignPptxElementSources(elements, ['4', '5', '6'].map((shapeId, order) => ({
    provider: 'pptx', kind: 'sp', name: '矩形', order, slideIndex: 0, shapeId,
  })))
  assert.deepEqual(elements.map(element => element.pptxSource?.shapeId), ['5', '6', '4'])
})
