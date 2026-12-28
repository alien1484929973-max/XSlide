import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, shallowRef } from 'vue'
import useAnimationPreview from '../views/Editor/Canvas/hooks/useAnimationPreview'
import { compileTimeline, createAnimationTimelineFromLegacy, type TimelineAnimation } from '@pptist/presentation-core'
import type { PPTAnimation, PPTWidgetElement, Slide } from '../types/slides'
import { useMainStore } from '../store/main'
import { useSlidesStore } from '../store/slides'
import { useSnapshotStore } from '../store/snapshot'
import useAddSlidesOrElements from '../hooks/useAddSlidesOrElements'
import useDeleteElement from '../hooks/useDeleteElement'
import useHistorySnapshot from '../hooks/useHistorySnapshot'
import useAnimationTarget from '../views/Editor/Toolbar/useAnimationTarget'
import {
  animationUpdate,
  animationsForElements,
  copyGroupAnimations,
  getAnimationConflict,
  getCopiedGroupAnimations,
  ungroupSingleMembers,
} from '../utils/animation'

const widget = (id: string, groupId?: string): PPTWidgetElement => ({
  id, groupId, type: 'widget', widgetId: 'counter',
  left: 0, top: 0, width: 100, height: 100, rotate: 0, widgetScroll: { mode: 'fit' },
})
const group: PPTAnimation = {
  id: 'group-in', elId: 'g', target: { groupId: 'g' },
  type: 'in', effect: 'fadeIn', duration: 300, trigger: 'click',
}
const part: PPTAnimation = {
  id: 'part-in', elId: 'counter', target: { elementId: 'counter', widgetPart: 'value' },
  type: 'in', effect: 'fadeIn', duration: 500, trigger: 'meantime',
}
const unsupported: TimelineAnimation = {
  id: 'imported', target: { sourceShapeId: '42' },
  timing: { duration: 300, delay: 50, trigger: 'withPrevious' },
  effect: { compatibility: 'unsupported', class: 'unknown' },
  source: { provider: 'pptx', timeNodeId: '7' },
}
const makeSlide = (animations: PPTAnimation[] = [group, part]): Slide => ({
  id: 'page', hidden: true,
  elements: [widget('a', 'g'), widget('counter'), widget('b', 'g')],
  animations, animationTimeline: createAnimationTimelineFromLegacy(animations),
})

test('whole groups, focused members and unrelated multi-selection have distinct targets', () => {
  setActivePinia(createPinia())
  const main = useMainStore()
  const slides = useSlidesStore()
  slides.setSlides([makeSlide()])
  const { target } = useAnimationTarget()
  main.setActiveElementIdList(['a', 'b'])
  assert.deepEqual(target.value, { groupId: 'g' })
  main.setActiveGroupElementId('b')
  assert.deepEqual(target.value, { elId: 'b' })
  main.setActiveGroupElementId('')
  main.setActiveElementIdList(['a', 'counter'])
  assert.equal(target.value, null)
  assert.ok(getAnimationConflict(slides.currentSlide, ['a', 'counter']))
  assert.equal(getAnimationConflict(slides.currentSlide, ['counter']), '')
  const member = { ...part, elId: 'a', target: { elementId: 'a', widgetPart: 'value' } }
  assert.ok(getAnimationConflict(makeSlide([member]), ['g'], 'g'))
})

test('editor playback uses core steps for groups, duplicate effects and independent widget parts', () => {
  setActivePinia(createPinia())
  const slides = useSlidesStore()
  const effects: PPTAnimation[] = [
    group, part, { ...part, id: 'part-update' },
    { ...part, id: 'title', target: { elementId: 'counter', widgetPart: 'title' } },
    { ...group, id: 'group-out', type: 'out', effect: 'fadeOut', trigger: 'auto' },
  ]
  slides.setSlides([makeSlide(effects)])
  const steps = slides.formatedAnimations
  const expected = compileTimeline(slides.currentSlide.animationTimeline)
  assert.deepEqual(steps.map(step => step.animations.map(item => item.id)),
    expected.map(step => step.animations.map(item => item.id)))
  assert.deepEqual(steps[0].animations.map(item => item.id), ['group-in', 'part-update', 'title'])
  assert.ok(steps[0].autoNext)
  slides.updateSlide(animationUpdate(slides.currentSlide, [part]))
  assert.equal(slides.currentSlide.hidden, true)
  assert.deepEqual(slides.currentSlideAnimations.map(item => item.id), [part.id])
})

test('edits preserve source timing, timeline-only entries and explicit removal of a widget part', () => {
  const slide = makeSlide()
  const timeline = slide.animationTimeline!.animations
  timeline[0].timing.acceleration = 0.2
  timeline[0].effect.compatibility = 'approximate'
  timeline[0].source = { provider: 'pptx', timeNodeId: '13' }
  timeline.splice(1, 0, unsupported)
  const changes = animationUpdate(slide, [
    { ...part, target: { elementId: 'counter', widgetPart: undefined } },
    { ...group, duration: 730 },
  ])
  const result = changes.animationTimeline.animations
  assert.deepEqual(result.map(item => item.id), [part.id, unsupported.id, group.id])
  assert.equal(result[0].target.widgetPart, undefined)
  assert.deepEqual(result[1], unsupported)
  assert.equal(result[2].timing.duration, 730)
  assert.equal(result[2].timing.acceleration, 0.2)
  assert.equal(result[2].effect.compatibility, 'approximate')
  assert.equal(result[2].source?.timeNodeId, '13')
  const removed = animationUpdate({ ...slide, ...changes }, [])
  assert.deepEqual(removed.animationTimeline.animations, [unsupported])
})

test('copy only complete groups and remap timeline and editable ids together', () => {
  const slide = makeSlide()
  slide.animationTimeline!.animations.push({ ...unsupported, target: { groupId: 'g' } })
  assert.deepEqual(getCopiedGroupAnimations(slide, [slide.elements[0]]), [])
  const copies = getCopiedGroupAnimations(slide, slide.elements)
  assert.equal(copies.length, 2)
  const dest = makeSlide([part])
  const result = copyGroupAnimations(copies, { g: 'clone' }, dest)
  const editable = result.animations!
  const timeline = result.animationTimeline!.animations
  assert.equal(editable.length, 2)
  assert.equal(timeline.length, 3)
  assert.equal(editable[1].elId, 'clone')
  assert.equal(editable[1].target?.groupId, 'clone')
  assert.equal(editable[1].id, timeline[1].id)
  assert.notEqual(timeline[1].id, group.id)
  assert.equal(timeline[2].target.groupId, 'clone')
  assert.deepEqual(timeline[2].source, unsupported.source)
  assert.equal(slide.animationTimeline!.animations[0].target.groupId, 'g')
  assert.deepEqual(copyGroupAnimations(copies, {}, dest), {})
})

test('dissolving a group removes just its animations from both representations', () => {
  const slide = makeSlide()
  slide.animationTimeline!.animations.push(unsupported)
  const elements = ungroupSingleMembers(slide.elements.filter(el => el.id !== 'a'))
  assert.equal(elements.find(el => el.id === 'b')?.groupId, undefined)
  const update = animationsForElements(slide, elements)
  assert.deepEqual(update.animations, [part])
  assert.deepEqual(update.animationTimeline?.animations.map(item => item.id), [part.id, unsupported.id])
  assert.deepEqual(animationsForElements(slide, slide.elements).animations, [group, part])
})

test('copying a page and then pasting and deleting a group keeps original animation identities intact', async () => {
  setActivePinia(createPinia())
  const slides = useSlidesStore()
  const main = useMainStore()
  const snapshots = useSnapshotStore()
  const { flushHistorySnapshots } = useHistorySnapshot()
  const { addSlidesFromData, addElementsFromData } = useAddSlidesOrElements()
  const { deleteElement } = useDeleteElement()
  const original = makeSlide()
  slides.setSlides([original])
  await snapshots.resetSnapshotDatabase()

  addSlidesFromData([structuredClone(original)])
  const copy = slides.currentSlide
  assert.notEqual(copy.id, original.id)
  assert.ok(copy.hidden)
  const groupId = copy.elements[0].groupId
  assert.ok(groupId)
  assert.notEqual(groupId, 'g')
  assert.equal(copy.elements[2].groupId, groupId)
  assert.equal(copy.animations![0].elId, groupId)
  assert.equal(copy.animations![0].target?.groupId, groupId)
  assert.equal(copy.animationTimeline!.animations[0].target.groupId, groupId)
  assert.equal(copy.animationTimeline!.animations[0].id, copy.animations![0].id)
  assert.equal(copy.animationTimeline!.animations[1].target.elementId, copy.elements[1].id)
  assert.equal(copy.animationTimeline!.animations[1].target.widgetPart, 'value')
  assert.deepEqual(copy.elements.map(el => el.type === 'widget' && el.widgetStateKey), ['a', 'counter', 'b'])
  await flushHistorySnapshots()

  const members = original.elements.filter(el => el.groupId === 'g')
  addElementsFromData(structuredClone(members), {
    sourceSlideId: original.id,
    groupAnimations: getCopiedGroupAnimations(original, members),
  })
  const pastedGroupId = main.activeElementList[0].groupId
  assert.ok(pastedGroupId)
  assert.notEqual(groupId, pastedGroupId)
  assert.equal(slides.currentSlideAnimations[2].target?.groupId, pastedGroupId)
  assert.equal(slides.currentSlide.animationTimeline!.animations[2].target.groupId, pastedGroupId)
  await flushHistorySnapshots()

  main.setActiveGroupElementId(main.activeElementList[0].id)
  deleteElement()
  await flushHistorySnapshots()
  assert.equal(slides.currentSlide.elements.length, 4)
  assert.equal(slides.currentSlide.elements[3].groupId, undefined)
  assert.equal(slides.currentSlideAnimations.length, 2)
  assert.deepEqual(slides.currentSlide.animationTimeline, copy.animationTimeline)
  assert.equal(slides.slides[0].animations![0].elId, 'g')
  await snapshots.unDo()
  assert.equal(slides.currentSlide.elements.length, 5)
  assert.equal(slides.currentSlide.animationTimeline!.animations[2].target.groupId, pastedGroupId)
  await snapshots.reDo()
  assert.equal(slides.currentSlideAnimations.length, 2)
})

test('batch page copies remap explicit Morph pairs and exclusions across a hidden page', async () => {
  setActivePinia(createPinia())
  const slides = useSlidesStore()
  const { addSlidesFromData } = useAddSlidesOrElements()
  const { flushHistorySnapshots } = useHistorySnapshot()
  const source: Slide = { id: 'source', elements: [widget('first')] }
  const hidden: Slide = { id: 'hidden', hidden: true, elements: [widget('hidden-id')] }
  const destination: Slide = {
    id: 'destination', elements: [widget('second'), widget('excluded')],
    transition: {
      type: 'morph', duration: 780, source: 'editor',
      morph: {
        mode: 'byWord',
        links: [
          { fromElementId: 'first', toElementId: 'second' },
          { fromElementId: 'hidden-id', toElementId: 'second' },
          { fromElementId: 'first', toElementId: 'gone' },
        ],
        excludedToElementIds: ['excluded', 'gone'],
      },
    },
  }
  slides.setSlides([{ id: 'initial', elements: [] }])
  await useSnapshotStore().resetSnapshotDatabase()
  addSlidesFromData(structuredClone([source, hidden, destination]))
  await flushHistorySnapshots()
  const [, copiedSource, copiedHidden, copiedDestination] = slides.slides
  assert.equal(copiedHidden.hidden, true)
  assert.equal(copiedDestination.transition?.duration, 780)
  assert.deepEqual(copiedDestination.transition?.morph, {
    mode: 'byWord',
    links: [{ fromElementId: copiedSource.elements[0].id, toElementId: copiedDestination.elements[0].id }],
    excludedToElementIds: [copiedDestination.elements[1].id],
  })
  assert.notEqual(copiedSource.elements[0].id, 'first')
  assert.notEqual(copiedDestination.elements[1].id, 'excluded')

  addSlidesFromData(structuredClone([destination]))
  await flushHistorySnapshots()
  assert.deepEqual(slides.currentSlide.transition?.morph, {
    mode: 'byWord', excludedToElementIds: [slides.currentSlide.elements[1].id],
  })
})

test('group previews reuse the canvas node and cancel on replay, selection change and scope disposal', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'CSS')
  Object.defineProperty(globalThis, 'CSS', { value: { escape: (id: string) => id }, configurable: true })
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    if (previous) Object.defineProperty(globalThis, 'CSS', previous)
    else Reflect.deleteProperty(globalThis, 'CSS')
  })
  setActivePinia(createPinia())
  const main = useMainStore()
  const slides = useSlidesStore()
  slides.setSlides([makeSlide([group])])
  const selectors: string[] = []
  const style = { visibility: '', clipPath: '', opacity: '', transform: 'rotate(5deg)' }
  let cancellations = 0
  const node = {
    style,
    querySelectorAll: () => [],
    querySelector: () => null,
    animate: () => {
      let cancel!: () => void
      const finished = new Promise<void>(resolve => cancel = resolve)
      return {
        finished,
        cancel: () => {
          cancellations++
          cancel()
        },
      }
    },
  }
  const viewport = {
    querySelector: (selector: string) => {
      selectors.push(selector)
      return node
    },
  } as unknown as HTMLElement
  scope.run(() => useAnimationPreview(shallowRef(viewport), shallowRef(slides.currentSlide.elements)))
  const preview = () => main.setAnimationPreview({ slideId: 'page', animationIds: [group.id] })
  preview()
  await nextTick()
  assert.deepEqual(selectors, ['[data-group-id="g"]'])
  assert.equal(style.visibility, 'visible')
  preview()
  await nextTick()
  assert.equal(cancellations, 1)
  assert.equal(selectors.length, 2)
  main.setActiveElementIdList(['a', 'b'])
  assert.equal(cancellations, 2)
  assert.equal(main.animationPreview, null)
  assert.equal(style.visibility, '')
  assert.equal(style.transform, 'rotate(5deg)')
  main.setHiddenElementIdList(['a', 'b'])
  preview()
  await nextTick()
  assert.equal(selectors.length, 2)
  main.setHiddenElementIdList([])
  preview()
  await nextTick()
  scope.stop()
  assert.equal(main.animationPreview, null)
  assert.equal(cancellations, 3)
  assert.equal(style.visibility, '')
})
