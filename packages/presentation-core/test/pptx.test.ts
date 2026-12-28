import assert from 'node:assert/strict'
import test from 'node:test'
import { DOMParser, XMLSerializer, type Node as XmldomNode } from '@xmldom/xmldom'
import JSZip from 'jszip'
import {
  createLegacyPptAnimations,
  embedXSlidePresentationDocument,
  parsePptxImportMetadata,
  type PptxXmlRuntime,
} from '../src/index'

const xmlRuntime: PptxXmlRuntime = {
  parse: source => new DOMParser().parseFromString(source, 'application/xml') as unknown as XMLDocument,
  serialize: node => new XMLSerializer().serializeToString(node as unknown as XmldomNode),
}

const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"
  xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="4" name="!!hero"/>
          <p:cNvSpPr/>
          <p:nvPr><p14:creationId val="{creation-4}"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr/>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:transition p14:dur="900">
    <p:extLst>
      <p:ext uri="{9D8B030D-6E8B-4F1D-A177-3A5BDBA764F8}">
        <p159:morph option="byObject"/>
      </p:ext>
    </p:extLst>
  </p:transition>
  <p:timing>
    <p:tnLst>
      <p:par>
        <p:cTn id="6" presetID="10" presetClass="entr" nodeType="clickEffect" dur="500">
          <p:stCondLst><p:cond delay="250"/></p:stCondLst>
          <p:childTnLst>
            <p:animEffect filter="fade">
              <p:cBhvr>
                <p:cTn id="7" dur="500"/>
                <p:tgtEl><p:spTgt spid="4"/></p:tgtEl>
              </p:cBhvr>
            </p:animEffect>
          </p:childTnLst>
        </p:cTn>
      </p:par>
      <p:par>
        <p:cTn id="9" presetID="1" presetClass="path" nodeType="afterEffect" dur="800">
          <p:childTnLst>
            <p:animMotion path="M 0 0 L 1 1 E">
              <p:cBhvr>
                <p:cTn id="10" dur="800"/>
                <p:tgtEl><p:spTgt spid="4"/></p:tgtEl>
              </p:cBhvr>
            </p:animMotion>
          </p:childTnLst>
        </p:cTn>
      </p:par>
    </p:tnLst>
  </p:timing>
</p:sld>`

test('PPTX metadata follows Office page order, omits orphan slides and detects the embedded source', async () => {
  const zip = new JSZip()
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  zip.file('ppt/presentation.xml', `<p:presentation xmlns:p="urn:p" xmlns:r="${rel}">
    <p:sldIdLst><p:sldId id="310" r:id="rId3"/><p:sldId id="306" r:id="rId1"/></p:sldIdLst>
  </p:presentation>`)
  zip.file('ppt/_rels/presentation.xml.rels', `<Relationships>
    <Relationship Id="rId1" Type="${rel}/slide" Target="slides/slide1.xml"/>
    <Relationship Id="rId3" Type="${rel}/slide" Target="/ppt/slides/./slide3.xml"/>
  </Relationships>`)
  zip.file('ppt/slides/slide1.xml', '<p:sld xmlns:p="urn:p" show="true"/>')
  zip.file('ppt/slides/slide2.xml', '<p:sld xmlns:p="urn:p"/>')
  zip.file('ppt/slides/slide3.xml', slideXml.replace('<p:sld ', '<p:sld show="0" '))
  await embedXSlidePresentationDocument(zip, { slides: [{ id: 'original', elements: [] }] })
  const result = await parsePptxImportMetadata(await zip.generateAsync({ type: 'arraybuffer' }), xmlRuntime)
  assert.equal(result.hasEmbeddedSource, true)
  assert.equal(result.incomplete, undefined)
  assert.deepEqual(result.slides.map(slide => slide.hidden), [true, undefined])
  assert.equal(result.slides[0].sourceElements[0].slideIndex, 0)
  assert.equal(result.slides[0].transition?.type, 'morph')
  assert.equal(result.slides[0].animationTimeline?.animations[0].target.sourceShapeId, '4')
  assert.equal(result.slides[1].animationTimeline, undefined)
})

test('legacy source parts are detected before prompting for the Office or interactive version', async () => {
  const zip = new JSZip()
  zip.file('pptist/presentation.json', '{}')
  zip.file('ppt/slides/slide1.xml', slideXml)
  const result = await parsePptxImportMetadata(await zip.generateAsync({ type: 'arraybuffer' }), xmlRuntime)
  assert.equal(result.hasEmbeddedSource, true)
  assert.equal(result.slides[0].sourceElements[0].shapeId, '4')
})

test('PPTX visibility accepts Office boolean representations and defaults to visible', async () => {
  const zip = new JSZip()
  for (const [index, show] of ['false', 'off', '0', 'true', 'on', '1', ''].entries()) {
    zip.file(`ppt/slides/slide${index + 1}.xml`, `<p:sld xmlns:p="urn:p" ${show ? `show="${show}"` : ''}/>`)
  }
  const result = await parsePptxImportMetadata(await zip.generateAsync({ type: 'arraybuffer' }), xmlRuntime)
  assert.equal(result.hasEmbeddedSource, false)
  assert.deepEqual(result.slides.map(slide => Boolean(slide.hidden)), [true, true, true, false, false, false, false])
})

test('empty manifests ignore stale slide parts and broken Office links still allow source recovery', async () => {
  const zip = new JSZip()
  zip.file('ppt/slides/slide1.xml', slideXml)
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p"><p:sldIdLst/></p:presentation>')
  const empty = await parsePptxImportMetadata(await zip.generateAsync({ type: 'arraybuffer' }), xmlRuntime)
  assert.equal(empty.slides.length, 0)
  assert.equal(empty.incomplete, undefined)
  await embedXSlidePresentationDocument(zip, { slides: [{ id: 'original', elements: [] }] })
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p"><p:sldIdLst><p:sldId id="300"/></p:sldIdLst></p:presentation>')
  const broken = await parsePptxImportMetadata(await zip.generateAsync({ type: 'arraybuffer' }), xmlRuntime)
  assert.equal(broken.hasEmbeddedSource, true)
  assert.equal(broken.incomplete, true)
  assert.equal(broken.slides.length, 0)
})

test('PPTX metadata parser retains Morph, shape identity, and element timing', async () => {
  const zip = new JSZip()
  zip.file('ppt/slides/slide1.xml', slideXml)
  const buffer = await zip.generateAsync({ type: 'arraybuffer' })

  const result = await parsePptxImportMetadata(buffer, xmlRuntime)
  const slide = result.slides[0]

  assert.equal(slide.transition?.type, 'morph')
  assert.equal(slide.transition?.duration, 900)
  assert.equal(slide.transition?.morph?.mode, 'byObject')
  assert.equal(slide.sourceElements[0].shapeId, '4')
  assert.equal(slide.sourceElements[0].name, '!!hero')
  assert.equal(slide.sourceElements[0].creationId, '{creation-4}')

  const animation = slide.animationTimeline?.animations[0]
  assert.equal(animation?.target.sourceShapeId, '4')
  assert.equal(animation?.timing.duration, 500)
  assert.equal(animation?.timing.delay, 250)
  assert.equal(animation?.timing.trigger, 'click')
  assert.equal(animation?.effect.class, 'entrance')
  assert.equal(animation?.effect.presetId, 10)
  assert.equal(animation?.effect.compatibility, 'mapped')
  assert.deepEqual(animation?.effect.canonical, { kind: 'fade', phase: 'entrance' })

  const motion = slide.animationTimeline?.animations[1]
  assert.equal(motion?.effect.class, 'motionPath')
  assert.equal(motion?.effect.motionPath, 'M 0 0 L 1 1 E')
  assert.equal(motion?.effect.compatibility, 'mapped')
  assert.deepEqual(motion?.effect.canonical, {
    kind: 'motionPath', phase: 'motionPath', path: 'M 0 0 L 1 1 E',
  })

  const legacy = createLegacyPptAnimations(slide.animationTimeline, shapeId => shapeId === '4' ? 'element-4' : undefined)
  assert.equal(legacy.length, 2)
  assert.equal(legacy[0].elId, 'element-4')
  assert.equal(legacy[0].effect, 'fadeIn')
  assert.equal(legacy[0].delay, 250)
  assert.equal(legacy[1].type, 'motion')
  assert.equal(legacy[1].effect, 'motionPath')
  assert.equal(legacy[1].motionPath, 'M 0 0 L 1 1 E')
  assert.equal(legacy[1].target?.elementId, 'element-4')

  const grouped = createLegacyPptAnimations(
    slide.animationTimeline,
    () => undefined,
    shapeId => shapeId === '4' ? 'group-4' : undefined,
  )
  assert.equal(grouped.length, 2)
  assert.equal(grouped[0].elId, 'group-4')
  assert.equal(grouped[0].target?.elementId, undefined)
  assert.equal(grouped[0].target?.groupId, 'group-4')
})

test('PPTX import preserves paragraph and character animation targets', async () => {
  const scopedXml = slideXml.replace(
    '<p:spTgt spid="4"/>',
    '<p:spTgt spid="4"><p:pRg st="1" end="2"/><p:charRg st="3" end="6"/></p:spTgt>',
  )
  const zip = new JSZip()
  zip.file('ppt/slides/slide1.xml', scopedXml)
  const buffer = await zip.generateAsync({ type: 'arraybuffer' })
  const result = await parsePptxImportMetadata(buffer, xmlRuntime)
  const animation = result.slides[0].animationTimeline?.animations[0]

  assert.deepEqual(animation?.target.paragraphRange, { start: 1, end: 2 })
  assert.deepEqual(animation?.target.characterRange, { start: 3, end: 6 })
  assert.equal(animation?.effect.compatibility, 'approximate')

  const legacy = createLegacyPptAnimations(result.slides[0].animationTimeline, () => 'element-4')
  assert.deepEqual(legacy[0].target?.paragraphRange, { start: 1, end: 2 })
  assert.deepEqual(legacy[0].target?.characterRange, { start: 3, end: 6 })
  assert.equal(legacy[0].target?.elementId, 'element-4')
})

const wipeSlideXml = (direction: 'left' | 'right' | 'up' | 'down', phase: 'entr' | 'exit') => `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="4" name="wipe-target"/></p:nvSpPr></p:sp></p:spTree></p:cSld>
  <p:timing><p:tnLst><p:par>
    <p:cTn id="22" presetID="22" presetClass="${phase}" nodeType="clickEffect" dur="750" repeatCount="2000" autoRev="1" accel="20000" decel="20000">
      <p:stCondLst><p:cond delay="125"/></p:stCondLst>
      <p:childTnLst><p:animEffect transition="${phase === 'exit' ? 'out' : 'in'}" filter="wipe(${direction})">
        <p:cBhvr><p:cTn id="23" dur="750"/><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr>
      </p:animEffect></p:childTnLst>
    </p:cTn>
  </p:par></p:tnLst></p:timing>
</p:sld>`

for (const direction of ['left', 'right', 'up', 'down'] as const) {
  for (const phase of ['entr', 'exit'] as const) {
    test(`PPTX imports preset 22 ${direction} ${phase} as canonical wipe`, async () => {
      const zip = new JSZip()
      zip.file('ppt/slides/slide1.xml', wipeSlideXml(direction, phase))
      const buffer = await zip.generateAsync({ type: 'arraybuffer' })
      const result = await parsePptxImportMetadata(buffer, xmlRuntime)
      const animation = result.slides[0].animationTimeline?.animations[0]

      assert.equal(animation?.effect.presetId, 22)
      assert.equal(animation?.effect.direction, direction)
      assert.equal(animation?.effect.transition, phase === 'exit' ? 'out' : 'in')
      assert.equal(animation?.effect.compatibility, 'mapped')
      assert.deepEqual(animation?.effect.canonical, {
        kind: 'wipe',
        phase: phase === 'exit' ? 'exit' : 'entrance',
        direction,
      })
      assert.equal(animation?.timing.delay, 125)
      assert.equal(animation?.timing.repeatCount, 2)
      assert.equal(animation?.timing.autoReverse, true)
      assert.equal(animation?.timing.easing, 'ease-in-out')

      const legacy = createLegacyPptAnimations(result.slides[0].animationTimeline, () => 'element-4')
      assert.equal(legacy[0].effect, `wipe${phase === 'exit' ? 'Out' : 'In'}`)
      assert.equal(legacy[0].direction, direction)
      assert.match(legacy[0].source.rawXml || '', /animEffect/)
    })
  }
}

test('PPTX fly import retains diagonal direction as an independent effect option', async () => {
  const xml = wipeSlideXml('left', 'entr')
    .replace('presetID="22"', 'presetID="2"')
    .replace('filter="wipe(left)"', 'filter="fly(topLeft)"')
  const zip = new JSZip()
  zip.file('ppt/slides/slide1.xml', xml)
  const buffer = await zip.generateAsync({ type: 'arraybuffer' })
  const result = await parsePptxImportMetadata(buffer, xmlRuntime)
  const animation = result.slides[0].animationTimeline?.animations[0]

  assert.deepEqual(animation?.effect.canonical, {
    kind: 'fly', phase: 'entrance', direction: 'topLeft',
  })
  const legacy = createLegacyPptAnimations(result.slides[0].animationTimeline, () => 'element-4')
  assert.equal(legacy[0].effect, 'flyIn')
  assert.equal(legacy[0].direction, 'topLeft')
})

test('PPTX fly import derives direction from the Office preset subtype', async () => {
  const xml = wipeSlideXml('left', 'entr')
    .replace('presetID="22"', 'presetID="2" presetSubtype="4"')
    .replace('<p:animEffect transition="in" filter="wipe(left)">', '<p:anim calcmode="lin" valueType="num">')
    .replace('</p:animEffect>', '</p:anim>')
  const zip = new JSZip()
  zip.file('ppt/slides/slide1.xml', xml)
  const buffer = await zip.generateAsync({ type: 'arraybuffer' })
  const result = await parsePptxImportMetadata(buffer, xmlRuntime)
  const animation = result.slides[0].animationTimeline?.animations[0]

  assert.equal(animation?.effect.presetSubtype, 4)
  assert.deepEqual(animation?.effect.canonical, {
    kind: 'fly', phase: 'entrance', direction: 'down',
  })
})
