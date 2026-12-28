import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { parsePptxImportMetadata, writeOriginalPptx, type PptxXmlRuntime, type PptxOriginalPlan } from '../src/index'

const runtime: PptxXmlRuntime = {
  parse: xml => new DOMParser().parseFromString(xml, 'application/xml') as unknown as XMLDocument,
  serialize: String,
}
const shape = '<p:sp><p:nvSpPr><p:cNvPr id="2" name="重复"/></p:nvSpPr><p:spPr>' +
  '<a:xfrm><a:off x="10" y="30000"/><a:ext cx="100000" cy="125000"/></a:xfrm></p:spPr>' +
  '<p:txBody><a:p><a:r><a:t>标题</a:t></a:r></a:p></p:txBody></p:sp>'
const table = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3"/></p:nvGraphicFramePr><a:graphic><a:graphicData>' +
  '<a:tbl><a:tblPr><a:tableStyleId>test</a:tableStyleId></a:tblPr><a:tr>' +
  [0, 1].map(i => '<a:tc><a:txBody><a:p><a:r><a:rPr lang="zh-CN"/><a:t>17</a:t></a:r></a:p></a:txBody>' +
    (i ? '<a:tcPr/>' : '<a:tcPr><a:solidFill/></a:tcPr>') + '</a:tc>').join('') +
  '</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
const page = (body: string) => '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree>' + body +
  '</p:spTree></p:cSld><p:timing><p:spTgt spid="2"/></p:timing></p:sld>'
const first = 'ppt/slides/slide8.xml'
const fixture = (xml = page(shape + table)) => new JSZip()
  .file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst>' +
    '<p:sldId id="258" r:id="b"/><p:sldId id="256" r:id="a"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>')
  .file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Type="urn:p/slide" Target="slides/slide1.xml"/>' +
    '<Relationship Id="b" Type="urn:p/slide" Target="slides/slide8.xml"/></Relationships>')
  .file(first, xml).file('ppt/slides/slide1.xml', page(shape))
  .file('ppt/media/image.png', new Uint8Array([0, 220, 1, 32]))
  .file('ppt/notesSlides/notesSlide8.xml', '<p:notes xmlns:p="urn:p">保留原备注</p:notes>')
  .file('ppt/slideMasters/slideMaster1.xml', 'master')

const bytes = (zip: JSZip) => zip.generateAsync({ type: 'arraybuffer' })
const patch = (): PptxOriginalPlan => ({
  width: 1280, order: [0, 1],
  changes: [{ page: 0, objects: [{ kind: 'sp', shapeId: '2', text: { before: '标题', after: '测试&标题' } }] }],
})

test('an unchanged Office package is identical and text edits touch only the correct slide part in manifest order', async () => {
  const src = fixture()
  const data = await bytes(src)
  assert.equal(await writeOriginalPptx(data, { ...patch(), changes: [] }, runtime), data)
  const edited = await JSZip.loadAsync(await writeOriginalPptx(data, patch(), runtime))
  for (const file of Object.keys(src.files)) {
    if (src.files[file].dir) continue
    if (file === first) assert.equal(await edited.file(file)!.async('string'), page(shape + table).replace('标题', '测试&amp;标题'))
    else assert.deepEqual(await edited.file(file)!.async('uint8array'), await src.file(file)!.async('uint8array'))
  }
})

test('quoted attribute-like text in a shape name never diverts an edit to another shape', async () => {
  const decoy = shape.replace('id="2" name="重复"', `name="另一个 > id='2'" id="9"`)
  const original = page(decoy + shape)
  const data = await writeOriginalPptx(await bytes(fixture(original)), patch(), runtime)
  const xml = await (await JSZip.loadAsync(data)).file(first)!.async('string')
  assert.equal(xml, page(decoy + shape.replace('标题', '测试&amp;标题')))
})

test('changing the length of a character animation target is rejected without blocking unrelated targets', async () => {
  const source = (id: string) => bytes(fixture(page(shape + table).replace('<p:spTgt spid="2"/>',
    '<p:spTgt spid="' + id + '"><p:txEl><p:charRg st="0" end="1"/></p:txEl></p:spTgt>')))
  await assert.rejects(writeOriginalPptx(await source('2'), patch(), runtime), /按字符定位/)
  await writeOriginalPptx(await source('3'), patch(), runtime)
})

test('edit one of two equal cells, move and rotate the native object, reorder and hide by original page', async () => {
  const plan = patch()
  plan.order = [1, 0]
  plan.changes[0].hidden = true
  plan.changes[0].objects[0].move = { x: 1, y: -2, width: 4, height: 0, rotation: 12 }
  plan.changes[0].objects.push({ kind: 'graphicFrame', shapeId: '3', cells: [{ row: 0, column: 1, before: '17', after: '28' }] })
  const output = await writeOriginalPptx(await bytes(fixture()), plan, runtime)
  const xml = await (await JSZip.loadAsync(output)).file(first)!.async('string')
  assert.match(xml, /<a:xfrm rot="720000"><a:off x="9535" y="10950"\/><a:ext cx="138100" cy="125000"\/>/)
  assert.deepEqual(Array.from(xml.matchAll(/<a:t>(.*?)<\/a:t>/g), m => m[1]), ['测试&amp;标题', '17', '28'])
  const read = await parsePptxImportMetadata(output, runtime)
  assert.deepEqual(read.slides.map(s => s.hidden), [undefined, true])
  assert.deepEqual(read.slides.map(s => s.sourceElements.length), [1, 2])
})

test('refuse partial output when the source is ambiguous, stale, signed or mixed with another editable source', async () => {
  for (const doc of [fixture(page(shape + shape)), fixture(page(shape.replace('标题', '修改'))),
    fixture().file('_xmlsignatures/sig1.xml', 'signature'), fixture().file('pptist/presentation.json', '{}')]) {
    await assert.rejects(writeOriginalPptx(await bytes(doc), patch(), runtime))
  }
  const plan = patch()
  plan.changes.push({ page: 1, objects: [{ shapeId: '42', kind: 'pic' }] })
  const src = await bytes(fixture())
  await assert.rejects(writeOriginalPptx(src, plan, runtime), /第 2 页/)
  const original = await JSZip.loadAsync(src)
  assert.equal(await original.file(first)!.async('string'), page(shape + table))
  await assert.rejects(writeOriginalPptx(src, { ...patch(), order: [1, 1] }, runtime), /页面数量/)
})

test('single-master theme handles Chinese minor fonts and table tints while detecting explicit cell colors', async () => {
  const src = fixture()
    .file('ppt/slideMasters/_rels/slideMaster1.xml.rels', '<Relationships><Relationship Target="../theme/theme4.xml" Type="urn:p/theme"/></Relationships>')
    .file('ppt/theme/theme4.xml', '<a:theme xmlns:a="urn:a"><a:clrScheme><a:accent1><a:srgbClr val="4874CB"/></a:accent1></a:clrScheme>' +
      '<a:minorFont><a:latin typeface="Arial"/><a:font script="Hans" typeface="黑体"/></a:minorFont></a:theme>')
    .file('ppt/tableStyles.xml', '<a:tblStyleLst xmlns:a="urn:a"><a:tblStyle styleId="test"><a:fill><a:solidFill>' +
      '<a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tblStyle></a:tblStyleLst>')
  const doc = await parsePptxImportMetadata(await bytes(src), runtime)
  const tableStyle = doc.slides[0].sourceElements[1].typography
  assert.equal(tableStyle?.hans, '黑体')
  assert.equal(tableStyle?.tableTints?.get('#b6c7ea'), '#cfd6ec')
  assert.deepEqual(tableStyle?.explicitFills, new Set(['0/0']))
})
