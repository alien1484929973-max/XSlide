import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import PptxGenJS from 'pptxgenjs'
import JSZip from 'jszip'
import { parsePptxImportMetadata } from '@xslide/presentation-core'
import { createBlankPresentation } from '../utils/presentation'
import { planOriginalPptx } from '../utils/pptxOriginal'
import { postProcessPptxExport } from '../utils/pptxExport'
import { applyPptxChineseFont, pptxTableColor } from '../utils/pptxImport'
import type { PPTShapeElement, PPTTextElement } from '../types/slides'

const make = () => {
  const baseline = createBlankPresentation()
  const text: PPTTextElement = {
    id: 'text', type: 'text', left: 10, top: 50, width: 200, height: 70, rotate: 0,
    defaultColor: '#000', defaultFontName: '', content: '<p style="text-align:left"><span style="font-size:24px">原题</span></p>',
    source: { provider: 'pptx', slideIndex: 0, shapeId: '12' },
  }
  baseline.slides[0].elements = [text]
  baseline.slides.push({ id: 'extra', hidden: true, elements: [] })
  const original = { file: new File([], 'lesson.pptx'), baseline, exactIds: new Set(['text']) }
  const current = structuredClone(baseline)
  return { original, current, element: current.slides[0].elements[0] as PPTTextElement }
}

test('visiting pages does not count as a change, but changing order or the editable size does', () => {
  const { original, current, element } = make()
  current.lastSlideIndex = 1
  current.title = '另存'
  element.height = 44
  assert.deepEqual(planOriginalPptx(original, current).changes, [])
  element.width += 25
  current.slides.reverse()
  current.slides[0].hidden = false
  const plan = planOriginalPptx(original, current)
  assert.deepEqual(plan.order, [1, 0])
  assert.equal(plan.changes[0].hidden, false)
  assert.deepEqual(plan.changes[1].objects[0].move, { x: 0, y: 0, width: 25, height: 0, rotation: 0 })
})

test('use the editor schema for changes and block unsupported edits, guessed identities and stale pages', t => {
  const prev = globalThis.document
  const { document } = new Window()
  Object.assign(globalThis, { document })
  t.after(() => {
    Object.assign(globalThis, { document: prev })
  })
  const { original, current, element } = make()
  const plan = () => planOriginalPptx(original, current)
  element.content = '<p><span style="font-size:24px">新的题目</span></p>'
  const edit = plan().changes[0].objects[0].text
  assert.equal(edit?.before, '原题')
  assert.equal(edit?.after, '新的题目')
  element.content = '<p><span style="font-size:48px">新问题</span></p>'
  assert.throws(plan, /样式/)
  element.content = '<p><span style="font-size:24px">新问题</span></p>'
  original.exactIds.clear()
  assert.throws(plan, /精确定位/)
  current.slides[0].remark = '新增的备注'
  assert.throws(plan, /第 1 页.*备注/)
  current.slides.pop()
  assert.throws(plan, /增加或删除页面/)
})

test('theme mapping preserves explicit table colors and explicitly specified fonts', () => {
  const { document } = new Window()
  const source = {
    provider: 'pptx' as const, shapeId: '1', slideIndex: 0, order: 0, kind: 'graphicFrame',
    typography: { tableTints: new Map([['#b6c7ea', '#cfd6ec']]), explicitFills: new Set(['0/1']), latin: 'Arial', hans: '黑体' },
  }
  const container = document.createElement('div')
  container.innerHTML = '<span style="font-family:Arial">中文</span><span style="font-family:Arial">17</span><span style="font-family:宋体">文本</span>'
  applyPptxChineseFont(container as unknown as HTMLElement, source)
  assert.deepEqual(Array.from(container.querySelectorAll('span'), node => node.style.fontFamily), ['黑体', 'Arial', '宋体'])
  assert.equal(pptxTableColor(source, 0, 1, '#B6C7EA'), '#B6C7EA')
  assert.equal(pptxTableColor(source, 1, 0, '#B6C7EA'), '#cfd6ec')
})

test('standard export merges a caption into its shape and preserves one native group and click target', async t => {
  const original = { DOMParser: globalThis.DOMParser, XMLSerializer: globalThis.XMLSerializer }
  Object.assign(globalThis, { DOMParser, XMLSerializer })
  t.after(() => {
    Object.assign(globalThis, original)
  })
  const source = createBlankPresentation()
  const slide = source.slides[0]
  const pptx = new PptxGenJS()
  const native = pptx.addSlide()
  for (const [i, id] of ['aa', 'bb'].entries()) {
    const rect = { x: 1 + 3 * i, y: 2, w: 2, h: 1 }
    native.addShape('rect', { ...rect, objectName: 'xslide:' + id })
    native.addText('标题' + i, { ...rect, objectName: 'xslide:text:' + id })
    slide.elements.push({ id, type: 'shape', groupId: 'grp', text: { content: '标题' + i } } as PPTShapeElement)
  }
  slide.turningMode = 'no'
  slide.animations = [{ id: 'fade', elId: 'grp', target: { groupId: 'grp' }, type: 'in', effect: 'fadeIn', trigger: 'click', duration: 400 }]
  const pkg = await pptx.write({ outputType: 'arraybuffer' })
  assert.ok(pkg instanceof ArrayBuffer)
  const bytes = await (await postProcessPptxExport(pkg, source)).arrayBuffer()
  const xml = await (await JSZip.loadAsync(bytes)).file('ppt/slides/slide1.xml')!.async('string')
  assert.equal(xml.match(/<p:sp>/g)?.length, 2)
  assert.equal(xml.match(/<p:txBody>/g)?.length, 2)
  assert.doesNotMatch(xml, /<p:transition|xslide:text:/)
  const page = (await parsePptxImportMetadata(bytes)).slides[0]
  assert.equal(page.sourceElements.length, 1)
  assert.equal(page.sourceElements[0].kind, 'grpSp')
  assert.equal(page.sourceElements[0].children?.length, 2)
  assert.equal(page.animationTimeline?.animations.length, 1)
  assert.equal(page.animationTimeline?.animations[0].target.sourceShapeId, page.sourceElements[0].shapeId)
})
