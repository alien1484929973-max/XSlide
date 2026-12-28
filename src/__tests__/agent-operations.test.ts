import assert from 'node:assert/strict'
import test from 'node:test'
import type { PresentationContent } from '../types/cloud'
import { applyAgentOperations, assertAgentDocument, sanitizeAgentDocument } from '../agent/operations'

const presentation = (): PresentationContent => ({
  schemaVersion: 6, title: 'Test', width: 1000, height: 562.5,
  theme: { themeColors: ['#123456'], fontColor: '#333', fontName: '', backgroundColor: '#fff', outline: {}, shadow: { h: 0, v: 0, blur: 0, color: '#000' } },
  slides: [{ id: 'slide-a', elements: [{ id: 'text-a', type: 'text', left: 10, top: 10, width: 400, height: 80, rotate: 0, content: '<p>Original</p>', defaultFontName: '', defaultColor: '#333', morphKey: 'identity-a' }] }], lastSlideIndex: 0,
})
const sanitize = (html: string) => html.replace(/<script>[\s\S]*?<\/script>/g, '')

test('agent batches are atomic and preserve existing identities and untouched content', () => {
  const input = presentation()
  const original = JSON.stringify(input)
  const result = applyAgentOperations(input, [
    { type: 'element.update', slideId: 'slide-a', elementId: 'text-a', props: { left: 100 } },
    { type: 'element.add', slideId: 'slide-a', element: { type: 'text', left: 20, top: 150, width: 300, height: 90, content: '<p>New</p><script>evil()</script>' } },
  ], sanitize)
  assert.equal(JSON.stringify(input), original)
  assert.equal(result.content.slides[0].elements[0].morphKey, 'identity-a')
  assert.equal(result.content.slides[0].elements[0].left, 100)
  assert.equal(result.content.slides[0].elements[1].type, 'text')
  assert.equal((result.content.slides[0].elements[1] as { content: string }).content, '<p>New</p>')
  assert.equal(result.created.length, 1)
  assert.throws(() => applyAgentOperations(input, [
    { type: 'element.update', slideId: 'slide-a', elementId: 'text-a', props: { top: 100 } },
    { type: 'element.update', slideId: 'slide-a', elementId: 'missing', props: { top: 100 } },
  ], sanitize), /missing/)
  assert.equal(JSON.stringify(input), original)
})

test('agent rejects identity changes, unsafe keys, invalid geometry and transient new media', () => {
  const input = presentation()
  assert.throws(() => applyAgentOperations(input, [{ type: 'element.update', slideId: 'slide-a', elementId: 'text-a', props: { id: 'changed' } }], sanitize), /immutable_element_identity/)
  assert.throws(() => applyAgentOperations(input, JSON.parse('[{"type":"element.update","slideId":"slide-a","elementId":"text-a","props":{"__proto__":{}}}]'), sanitize), /__proto__/)
  assert.throws(() => applyAgentOperations(input, [{ type: 'element.update', slideId: 'slide-a', elementId: 'text-a', props: { width: -1 } }], sanitize), /invalid_geometry/)
  assert.throws(() => applyAgentOperations(input, [{ type: 'element.add', slideId: 'slide-a', element: { type: 'image', src: 'data:image/png;base64,AA', left: 0, top: 0, width: 10, height: 10 } }], sanitize), /Upload media/)
  assert.throws(() => assertAgentDocument({ ...input, schemaVersion: 999 }), /unsupported_schema/)
})

test('dependent animations must be cleared in the same atomic removal batch', () => {
  const input = presentation()
  input.slides[0].animations = [{ id: 'anim', elId: 'text-a', type: 'in', effect: 'fade', duration: 300, trigger: 'click' }]
  assert.throws(() => applyAgentOperations(input, [{ type: 'element.remove', slideId: 'slide-a', elementId: 'text-a' }], sanitize), /dependent references/)
  const result = applyAgentOperations(input, [
    { type: 'element.remove', slideId: 'slide-a', elementId: 'text-a' },
    { type: 'slide.update', slideId: 'slide-a', props: { animations: [] } },
  ], sanitize)
  assert.equal(result.content.slides[0].elements.length, 0)
})

test('slide reordering cannot silently invalidate manual Morph links', () => {
  const input = presentation()
  input.slides.push({ id: 'slide-b', elements: [{ ...input.slides[0].elements[0], id: 'text-b' }], transition: { type: 'morph', duration: 500, morph: { mode: 'byObject', links: [{ fromElementId: 'text-a', toElementId: 'text-b' }] } } })
  assert.throws(() => applyAgentOperations(input, [{ type: 'slide.order', slideIds: ['slide-b', 'slide-a'] }], sanitize), /dependent references/)
})

test('a hidden note between Morph pages does not invalidate a visible association', () => {
  const input = presentation()
  input.slides.push({ id: 'spare', hidden: true, elements: [] })
  input.slides.push({
    id: 'slide-b', elements: [{ ...input.slides[0].elements[0], id: 'text-b' }],
    transition: { type: 'morph', duration: 500, morph: { mode: 'byObject', links: [
      { fromElementId: 'text-a', toElementId: 'text-b' },
    ] } },
  })
  assert.doesNotThrow(() => sanitizeAgentDocument(input, sanitize))
})
