import assert from 'node:assert/strict'
import test from 'node:test'
import { assertAiContextUnchanged, assertAuthorizedAiOperations, assertPortableAiSlides, describeAiPreviewSlides } from '../agent/ai'
import type { PresentationContent } from '../types/cloud'

const context = { scope: 'selection' as const, slide: { id: 'slide-a' }, elements: [{ id: 'selected-a' }, { id: 'selected-b' }] }

test('AI edits keep the document and content captured before model generation', () => {
  const captured = { documentId: 'document-a', baseFingerprint: 'fingerprint-a' }
  assert.doesNotThrow(() => assertAiContextUnchanged(captured, 'document-a', 'fingerprint-a'))
  assert.throws(() => assertAiContextUnchanged(captured, 'document-b', 'fingerprint-a'), /切换文稿/)
  assert.throws(() => assertAiContextUnchanged(captured, 'document-a', 'fingerprint-b'), /生成期间发生变化/)
})

test('AI preview identifies inserted pages without treating later unchanged pages as edits', () => {
  const original = { slides: [{ id: 'first', elements: [] }, { id: 'last', elements: [] }] } as PresentationContent
  const candidate = { slides: [{ id: 'first', elements: [] }, { id: 'inserted', elements: [] }, { id: 'last', elements: [] }] } as PresentationContent
  assert.deepEqual(describeAiPreviewSlides(original, candidate).filter(slide => slide.status !== 'unchanged').map(slide => slide.id), ['inserted'])
})

test('AI selection edits cannot cross the authorized slide or element scope', () => {
  assert.doesNotThrow(() => assertAuthorizedAiOperations([{ type: 'element.update', slideId: 'slide-a', elementId: 'selected-a', props: { left: 80 } }], context))
  assert.throws(() => assertAuthorizedAiOperations([{ type: 'element.update', slideId: 'slide-a', elementId: 'other', props: { left: 80 } }], context), /未选中的元素/)
  assert.throws(() => assertAuthorizedAiOperations([{ type: 'element.remove', slideId: 'slide-b', elementId: 'selected-a' }], context), /未授权的页面/)
  assert.throws(() => assertAuthorizedAiOperations([{ type: 'slide.remove', slideId: 'slide-a' }], context), /不能增删或修改页面/)
  assert.throws(() => assertAuthorizedAiOperations([{ type: 'element.order', slideId: 'slide-a', elementIds: [] }], context), /未选元素的层级/)
})

test('AI media policy preserves existing assets but rejects new or replaced resources', () => {
  const original = {
    slides: [{ id: 'slide', elements: [{ id: 'image', type: 'image', src: 'https://media.example/original.webp', left: 0 }] }],
  } as unknown as PresentationContent
  const moved = structuredClone(original)
  moved.slides[0].elements[0].left = 80
  assert.doesNotThrow(() => assertPortableAiSlides(moved, original))
  const replaced = structuredClone(original)
  ;(replaced.slides[0].elements[0] as { src: string }).src = 'https://other.example/replaced.webp'
  assert.throws(() => assertPortableAiSlides(replaced, original), /新增或替换/)
  assert.throws(() => assertPortableAiSlides({ slides: [{ id: 'new', elements: [{ id: 'widget', type: 'widget' }] }] } as unknown as PresentationContent), /未经提供/)
})
