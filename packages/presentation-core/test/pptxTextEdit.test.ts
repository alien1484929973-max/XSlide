import assert from 'node:assert/strict'
import test from 'node:test'
import { patchPptxShapeText as patch } from '../src/pptxTextEdit'

const shape = (xml: string) =>
  '<p:sp><p:nvSpPr><p:cNvPr name="文字" id="15"/></p:nvSpPr><p:spPr/>' +
  '<p:txBody><a:bodyPr rtlCol="0"><a:spAutoFit/></a:bodyPr><a:lstStyle/>' +
  xml + '</p:txBody><p:extLst/></p:sp>'
const paragraph = (xml: string) =>
  '<a:p><a:pPr algn="ctr"><a:buNone/></a:pPr>' + xml + '<a:endParaRPr lang="zh-CN"/></a:p>'
const run = (value: string, bold = false) =>
  '<a:r><a:rPr lang="zh-CN"' + (bold ? ' b="1"' : '') + '/><a:t>' + value + '</a:t></a:r>'
const cell = (value: string) =>
  '<a:tc><a:txBody><a:bodyPr/>' + paragraph(run(value, true)) + '</a:txBody><a:tcPr marL="123"/></a:tc>'

test('native text writeback changes only the affected run and escapes literal user input', () => {
  const xml = shape(paragraph(run('实验') + run('旧讲义', true) + run('A&#x26;B&#33;')))
  assert.equal(patch(xml, '实验旧讲义A&B!', '实验旧讲义A&B!'), xml)
  assert.equal(
    patch(xml, '实验旧讲义A&B!', '实验改&写<说明> $& $1A&B!'),
    xml.replace('旧讲义', () => '改&amp;写&lt;说明&gt; $&amp; $1')
  )
  assert.equal(patch(xml, '实验旧讲义A&B!', '实验A&B!'), xml.replace('旧讲义', ''))
  assert.equal(patch(xml, '实验旧讲义A&B!', '实验旧讲义A&B!?'), xml.replace('A&#x26;B&#33;', 'A&amp;B!?'))
})

test('replacement and insertion preserve original run boundaries and whole graphemes', () => {
  const xml = shape(paragraph(run('红色') + run('蓝色', true) + run('🍏')))
  const changed = shape(paragraph(run('👩‍🎓绿') + run('色😀', true) + run('🍊')))
  assert.equal(patch(xml, '红色蓝色🍏', '👩‍🎓绿色😀🍊'), changed)
  assert.equal(patch(xml, '红色蓝色🍏', '红色和蓝色🍏'), xml.replace('红色', '红色和'))
  assert.equal(patch(xml, '红色蓝色🍏', '🍏'), xml.replace('红色', '').replace('蓝色', ''))
  assert.equal(patch(xml, '红色蓝色🍏', '红色蓝色🍎'), xml.replace('🍏', '🍎'))
})

test('explicit editor marks disambiguate boundary insertions and coalesced Office runs', () => {
  const xml = shape(paragraph(run('实验') + run('流程') + run('第二步', true)))
  const marks = [[{ before: '实验流程', after: '实验流程' }, { before: '第二步', after: '修订第二步' }]]
  assert.equal(patch(xml, '实验流程第二步', '实验流程修订第二步', marks), xml.replace('第二步', '修订第二步'))
  const moved = [[{ before: '实验流程', after: '实验流程第' }, { before: '第二步', after: '二步' }]]
  assert.equal(
    patch(xml, '实验流程第二步', '实验流程第二步', moved),
    xml.replace('流程', '流程第').replace('第二步', '二步')
  )
  const merged = [[{ before: '实验流程第二步', after: '实验流程第五步' }]]
  assert.equal(patch(xml, '实验流程第二步', '实验流程第五步', merged), xml.replace('第二步', '第五步'))
  assert.equal(patch(xml, '实验流程第二步', '实验流程第四步', marks), null)
  assert.equal(patch(xml, '实验流程第二步', '实验流程修订第二步', []), null)
  const mismatch = shape(paragraph(run('实验流程第') + run('二步', true)))
  assert.equal(patch(mismatch, '实验流程第二步', '实验流程修订第二步', marks), null)
})

test('paragraph breaks and empty or self-closing runs stay editable', () => {
  const head = paragraph(run('甲'))
  const blank = '<a:r><a:rPr b="1"/><a:t/></a:r>'
  const xml = shape(head + '\n  <a:p/>' + paragraph('') + paragraph(blank) + paragraph(run('乙')))
  const edit = patch(xml, '甲\n\n\n\n乙', '甲\n一\n二\n三\n')
  const inserted = (word: string) => '<a:r><a:t>' + word + '</a:t></a:r>'
  assert.equal(edit, shape(
    head + '\n  <a:p>' + inserted('一') + '</a:p>' + paragraph(inserted('二')) +
    paragraph(blank.replace('<a:t/>', '<a:t>三</a:t>')) + paragraph(run(''))
  ))
})

test('native table cells retain borders, formatting and significant spaces', () => {
  const xml = cell('42')
  assert.equal(patch(xml, '42', '  43\t'), xml.replace('<a:t>42', '<a:t xml:space="preserve">  43\t'))
  const encoded = '<a:t xml:space="preserve"> &#x1F60A; &quot;&apos;&amp; '
  const spaced = xml.replace('<a:t>42', encoded)
  assert.equal(patch(spaced, ' 😊 "\'& ', ' 保留 '), xml.replace('<a:t>42', '<a:t xml:space="preserve"> 保留 '))
})

test('stale source, extra paragraphs, unsupported fields and unsafe XML edits fail atomically', () => {
  const xml = shape(paragraph(run('旧')))
  assert.equal(patch(xml, '错误', '新'), null)
  assert.equal(patch(xml, '旧', '一\n二'), null)
  assert.equal(patch(xml, '旧', '\u0000'), null)
  assert.equal(patch(xml, '旧', '\uD83D'), null)
  assert.equal(patch(xml, '旧', '\r'), null)
  assert.equal(patch(xml + xml, '旧', '新'), null)
  assert.equal(patch(shape(paragraph(run('甲')) + paragraph(run('乙'))), '甲\n丙', '改\n丙'), null)
  for (const item of [
    '<a:fld id="x" type="slidenum"><a:t>3</a:t></a:fld>', '<a:br/>', '<m:oMath/>',
    '<a14:m/>', '<a:unsupported/>', '<!-- note -->', '<a:r/>',
  ]) assert.equal(patch(shape(paragraph(run('旧') + item)), '旧', '新'), null)
  assert.equal(patch(xml.replace('旧', '<![CDATA[旧]]>'), '旧', '新'), null)
  assert.equal(patch(xml.replace('<a:t>', '<a:unsupported/><a:t>'), '旧', '新'), null)
  assert.equal(patch(xml.replace('旧', '&#x110000;'), '旧', '新'), null)
  assert.equal(patch(xml.replace('旧', '&bogus;'), '&bogus;', '新'), null)
})
