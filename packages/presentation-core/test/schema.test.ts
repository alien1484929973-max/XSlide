import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import {
  embedPptistPresentationDocument,
  embedXSlidePresentationDocument,
  PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH,
  isExplicitPresentationLink,
  migratePresentationDocument,
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE,
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH,
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP,
  presentationTableHeightsFromPptx,
  presentationTableRowHeight,
  stripImplicitRichTextLinks,
  writePptxEmbeddedDocumentContentType,
  writePptxEmbeddedDocumentRelationship,
} from '../src/index'

const defaults = {
  title: 'Untitled',
  width: 1000,
  height: 562.5,
  theme: { color: '#fff' },
  slides: [{ id: 'blank' }],
}

test('schema migration upgrades v1 documents and clamps their last slide index', () => {
  const migrated = migratePresentationDocument({
    schemaVersion: 1,
    title: 'Legacy',
    width: 1200,
    height: 675,
    theme: { color: '#000' },
    slides: [{ id: 'one' }, { id: 'two' }],
    lastSlideIndex: 20,
  }, defaults)

  assert.equal(migrated.schemaVersion, 6)
  assert.equal(migrated.title, 'Legacy')
  assert.equal(migrated.width, 1200)
  assert.equal(migrated.lastSlideIndex, 1)
  assert.deepEqual(migrated.slides.map(slide => slide.id), ['one', 'two'])
})

test('v4 animation targets migrate unchanged and retain whole-widget semantics', () => {
  const slide = {
    id: 'one',
    elements: [{ id: 'widget', type: 'widget', widgetScroll: { mode: 'fit', scrollbar: 'hidden' } }],
    animationTimeline: { version: 1, animations: [{ id: 'show', target: { elementId: 'widget' } }] },
  }
  const migrated = migratePresentationDocument({ schemaVersion: 4, slides: [slide] }, defaults)
  assert.equal(migrated.schemaVersion, 6)
  assert.deepEqual(migrated.slides[0], slide)
})

test('legacy tables retain uniform heights while imported PPTX rows keep their individual sizes', () => {
  const table = { id: 'table', type: 'table', cellMinHeight: 36, data: [[], []] }
  const migrated = migratePresentationDocument({ schemaVersion: 4, slides: [{ id: 'one', elements: [table] }] }, defaults)
  assert.deepEqual(migrated.slides[0], { id: 'one', elements: [table] })
  assert.equal(presentationTableRowHeight(undefined, 1, table.cellMinHeight), 36)

  const imported = presentationTableHeightsFromPptx([80, 30, 55], 3, 2)
  assert.deepEqual(imported, { cellMinHeight: 60, rowHeights: [160, 60, 110] })
  assert.deepEqual(presentationTableHeightsFromPptx([0, 30], 3, 1), {
    cellMinHeight: 30, rowHeights: [30, 30, 30],
  })
})

test('legacy rounded callouts gain their original default edit handles without changing their path', () => {
  const slide = { id: 'one', elements: [
    { id: 'old', type: 'shape', pathFormula: 'roundMessage', path: 'M 0 0 Z' },
    { id: 'edited', type: 'shape', pathFormula: 'roundMessage', keypoints: [0.7, 0.3] },
  ] }
  const migrated = migratePresentationDocument({ schemaVersion: 4, slides: [slide] }, defaults)
  assert.deepEqual(migrated.slides[0], { id: 'one', elements: [
    { ...slide.elements[0], keypoints: [0.5, 0.2] },
    slide.elements[1],
  ] })
})

test('legacy lines keep their geometry and remain unbound after migration', () => {
  const line = { id: 'line', type: 'line', left: 12, top: 34, start: [0, 8], end: [80, 0] }
  const slide = { id: 'one', elements: [line] }
  const migrated = migratePresentationDocument({ schemaVersion: 4, slides: [slide] }, defaults)
  assert.deepEqual(migrated.slides[0], slide)
})

test('schema migration gives widgets an explicit hidden scrollbar policy', () => {
  const migrated = migratePresentationDocument({
    schemaVersion: 3,
    slides: [{
      id: 'one',
      elements: [
        { id: 'fixed', type: 'widget' },
        { id: 'long', type: 'widget', widgetScroll: { mode: 'document', overscroll: 'handoff' } },
      ],
    }],
  }, defaults)

  assert.deepEqual(migrated.slides[0], {
    id: 'one',
    elements: [
      {
        id: 'fixed',
        type: 'widget',
        widgetScroll: { mode: 'fit', overscroll: 'contain', scrollbar: 'hidden' },
      },
      {
        id: 'long',
        type: 'widget',
        widgetScroll: { mode: 'document', overscroll: 'handoff', scrollbar: 'hidden' },
      },
    ],
  })
})

test('PPTX package metadata exposes one stable embedded presentation part', () => {
  const contentTypes = writePptxEmbeddedDocumentContentType(
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
  )
  const relationships = writePptxEmbeddedDocumentRelationship(
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="office" Target="ppt/presentation.xml"/></Relationships>',
  )

  assert.ok(contentTypes.includes(`PartName="/${XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH}"`))
  assert.ok(contentTypes.includes(`ContentType="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE}"`))
  assert.match(relationships, /Id="rId3"/)
  assert.ok(relationships.includes(`Type="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP}"`))
  assert.ok(relationships.includes(`Target="${XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH}"`))
  assert.equal(writePptxEmbeddedDocumentContentType(contentTypes), contentTypes)
  assert.equal(writePptxEmbeddedDocumentRelationship(relationships), relationships)
})

test('XSlide preserves OPC namespaces and external links when refreshing source declarations', () => {
  const types = writePptxEmbeddedDocumentContentType('<ct:Types xmlns:ct="urn:types" />')
  assert.ok(types.includes('<ct:Override PartName="/xslide/presentation.json"'))
  assert.equal(writePptxEmbeddedDocumentContentType(types), types)
  const external = '<r:Relationship Id="rId1" TargetMode="External" Target="pptist/presentation.json" Type="external"/>'
  const rels = writePptxEmbeddedDocumentRelationship(`<r:Relationships xmlns:r="urn:rels">${external}</r:Relationships>`)
  assert.ok(rels.includes(external))
  assert.ok(rels.includes('<r:Relationship Id="rId2" Type="https://xslide.dev/relationships/presentation"'))
  assert.equal(writePptxEmbeddedDocumentRelationship(rels), rels)
})

test('PPTX package embedding writes the playback document and package declarations', async () => {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>',
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>',
  )
  await embedXSlidePresentationDocument(zip, { schemaVersion: 4, slides: [{ id: 'one' }] })

  assert.equal(
    await zip.file(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH)?.async('string'),
    '{"schemaVersion":4,"slides":[{"id":"one"}]}',
  )
  assert.ok((await zip.file('[Content_Types].xml')?.async('string'))?.includes(XSLIDE_PPTX_EMBEDDED_DOCUMENT_CONTENT_TYPE))
  assert.ok((await zip.file('_rels/.rels')?.async('string'))?.includes(XSLIDE_PPTX_EMBEDDED_DOCUMENT_RELATIONSHIP))
})

test('saving legacy or mixed PPTX files retains one source and unrelated Office declarations', async () => {
  const zip = new JSZip()
  zip.file(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH, '{"old":true}')
  zip.file('[Content_Types].xml', `<Types>
    <Override PartName='/pptist/presentation.json' ContentType='application/vnd.pptist.presentation+json'/>
    <Override PartName="/xslide/presentation.json" ContentType="stale"/>
    <Override PartName="/ppt/presentation.xml" ContentType="office"/>
  </Types>`)
  zip.file('_rels/.rels', `<Relationships>
    <Relationship Target='/pptist/presentation.json' Type='https://pptist.dev/relationships/presentation' Id='rId1'/>
    <Relationship Id="rId3" Type="stale" Target="xslide/presentation.json"></Relationship>
    <Relationship Id='rId5' Target="ppt/presentation.xml" Type="office"/>
  </Relationships>`)
  assert.equal(embedPptistPresentationDocument, embedXSlidePresentationDocument)
  await embedPptistPresentationDocument(zip, { id: 'first' })
  await embedXSlidePresentationDocument(zip, { id: 'second' })
  assert.equal(zip.file(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH), null)
  assert.equal(await zip.file('xslide/presentation.json')?.async('string'), '{"id":"second"}')
  for (const path of ['[Content_Types].xml', '_rels/.rels']) {
    const manifest = await zip.file(path)!.async('string')
    assert.equal(manifest.split('xslide/presentation.json').length, 2)
    assert.ok(manifest.includes('ppt/presentation.xml'))
    assert.doesNotMatch(manifest, /pptist|stale/)
  }
  assert.match(await zip.file('_rels/.rels')!.async('string'), /Id="rId6"/)
})

test('legacy implicit rich-text links are unwrapped without changing visible content', () => {
  const html = '<p><a href="1.7"><strong>1.7</strong></a> <a href="90.3">3</a> <a href="https://example.test/help">help</a></p>'

  assert.equal(
    stripImplicitRichTextLinks(html),
    '<p><strong>1.7</strong> 3 <a href="https://example.test/help">help</a></p>',
  )
  assert.equal(isExplicitPresentationLink('example.com'), false)
  assert.equal(isExplicitPresentationLink('javascript:alert(1)'), false)
  assert.equal(isExplicitPresentationLink('mailto:test@example.com'), true)
  assert.equal(isExplicitPresentationLink('../help'), true)
  assert.equal(isExplicitPresentationLink('#details'), true)
})

test('v6 preserves optional table/visibility values and rejects future schema downgrades', () => {
  const slides = [{ id: 'note', hidden: true, elements: [
    { type: 'table', cellPadding: [0, 2, 3, 4], data: [[{ formula: '=SUM(A2:A3)', formulaDecimalPlaces: 0 }]] },
  ] }]
  const migrated = migratePresentationDocument({ schemaVersion: 5, slides, width: Infinity, height: -1 }, defaults)
  assert.equal(migrated.width, defaults.width)
  assert.equal(migrated.height, defaults.height)
  assert.deepEqual(migrated.slides, slides)
  assert.throws(() => migratePresentationDocument({ schemaVersion: 999 }, defaults), /更高版本/)
})
