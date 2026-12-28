import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Window } from 'happy-dom'
import type { PlayerDocument, PlayerWidgetPlaybackEvent, PlayerWidgetRendererContext } from '../src/types'

// happy-dom shares prototypes between windows. A pending animation in the
// wheel test must not stall later tests or change the result by test order.
const mockAnimate = (t: TestContext, prototype: object, descriptor: PropertyDescriptor) => {
  const original = Object.getOwnPropertyDescriptor(prototype, 'animate')
  t.after(() => {
    if (original) Object.defineProperty(prototype, 'animate', original)
    else Reflect.deleteProperty(prototype, 'animate')
  })
  Object.defineProperty(prototype, 'animate', descriptor)
}

const installDom = () => {
  const window = new Window({ url: 'https://example.test/' })
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    SVGElement: window.SVGElement,
    ResizeObserver: window.ResizeObserver,
    getComputedStyle: window.getComputedStyle.bind(window),
  })
  const domHost = window.document.createElement('div')
  Object.defineProperties(domHost, {
    clientWidth: { value: 1000 },
    clientHeight: { value: 562.5 },
  })
  window.document.body.appendChild(domHost)
  return { window, host: domHost as unknown as HTMLElement }
}

test('standalone DOM package renders all formal element families without Vue', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    schemaVersion: 2,
    width: 1000,
    height: 562.5,
    theme: { fontName: 'Arial', fontColor: '#222', themeColors: ['#4472c4'] },
    slides: [{
      id: 'one',
      animationTimeline: {
        version: 1,
        animations: [{
          id: 'paragraph-in',
          target: { elementId: 'text', paragraphIndex: 0 },
          timing: { duration: 1, delay: 0, trigger: 'click' },
          effect: { class: 'entrance', canonical: { kind: 'fade', phase: 'entrance' } },
        }],
      },
      elements: [
        { id: 'text', type: 'text', left: 10, top: 10, width: 240, height: 80, rotate: 0, content: '<p>Hello<script>bad()</script></p>' },
        { id: 'image', type: 'image', left: 10, top: 100, width: 100, height: 100, rotate: 0, src: 'https://example.test/a.png', clip: { shape: 'heptagon', range: [[0, 0], [100, 100]] } },
        { id: 'shape', type: 'shape', left: 130, top: 100, width: 100, height: 100, rotate: 0, viewBox: [100, 100], path: 'M0 0L100 0L100 100Z', fill: '#f00' },
        { id: 'line', type: 'line', left: 10, top: 220, width: 2, start: [0, 0], end: [200, 40], style: 'dashed', color: '#000', points: ['arrow', 'dot'] },
        { id: 'table', type: 'table', left: 250, top: 10, width: 240, height: 120, rotate: 0, data: [[{ id: 'a', text: 'Cell', colspan: 1, rowspan: 1 }]], colWidths: [1], cellMinHeight: 30, outline: { width: 1, color: '#000' } },
        { id: 'latex', type: 'latex', left: 250, top: 150, width: 120, height: 50, rotate: 0, viewBox: [120, 50], path: 'M0 25L120 25', color: '#000', strokeWidth: 2 },
        { id: 'chart', type: 'chart', left: 500, top: 10, width: 300, height: 220, rotate: 0, chartType: 'bar', data: { labels: ['A'], legends: ['S'], series: [[1]] }, themeColors: ['#4472c4'] },
        { id: 'video', type: 'video', left: 500, top: 250, width: 160, height: 90, rotate: 0, src: 'https://example.test/a.mp4', autoplay: false },
        { id: 'audio', type: 'audio', left: 680, top: 250, width: 40, height: 40, rotate: 0, src: 'https://example.test/a.mp3', autoplay: false, loop: false, color: '#444' },
      ],
    }],
  }, {
    sanitizeHtml: html => html.replace(/<script[\s\S]*?<\/script>/gi, ''),
    resolveResourceUrl: url => url.startsWith('javascript:') ? null : url,
  })

  assert.equal(host.querySelectorAll('[data-pptist-element-id]').length, 9)
  assert.equal(host.querySelectorAll('[data-xslide-element-id][data-pptist-element-id]').length, 9)
  assert.ok(host.querySelector('.xslide-player-viewport.pptist-player-viewport .xslide-player-canvas.pptist-player-canvas'))
  assert.equal(host.querySelector('[data-xslide-slide-id="one"] .xslide-player-text')?.textContent, 'Hello')
  assert.ok(host.ownerDocument.getElementById('xslide-presentation-player-styles'))
  assert.equal(host.querySelector('.pptist-player-text')?.textContent, 'Hello')
  assert.equal((host.querySelector('.pptist-player-text p') as HTMLElement).style.visibility, 'hidden')
  assert.match((host.querySelector('.pptist-player-image') as HTMLElement).style.clipPath, /polygon/)
  assert.equal(host.querySelector('.pptist-player-cell-text')?.textContent, 'Cell')
  assert.ok(host.querySelector('.pptist-player-chart svg'))
  assert.ok(host.querySelector('video'))
  assert.ok(host.querySelector('audio'))
  assert.equal(player.state.slideCount, 1)
  await player.next()
  assert.equal((host.querySelector('.pptist-player-text p') as HTMLElement).style.visibility, 'visible')
  player.destroy()
  assert.equal(host.querySelector('.pptist-player-viewport'), null)
  await window.happyDOM.abort()
})

test('new and legacy host selectors both suppress click, key and wheel navigation', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, resolvePlayerWheelIntent } = await import('../src/index')
  host.classList.add('pptist-player-host', 'existing')
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5,
    slides: [{ id: 'one', elements: [] }, { id: 'two', elements: [] }],
  }, { className: 'existing extra', clickToAdvance: true, wheel: true })
  try {
    assert.ok(host.matches('.xslide-player-host.pptist-player-host.existing.extra'))
    const viewport = host.querySelector<HTMLElement>('.xslide-player-viewport')!
    for (const prefix of ['xslide', 'pptist']) {
      const region = host.ownerDocument.createElement('div')
      region.setAttribute(`data-${prefix}-no-advance`, '')
      viewport.appendChild(region)
      assert.equal(resolvePlayerWheelIntent(region, viewport, 0, 45), 'interactive')
      region.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event)
      region.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }) as unknown as Event)
      await new Promise(resolve => setTimeout(resolve, 0))
      assert.equal(player.state.slideIndex, 0)
      region.removeAttribute(`data-${prefix}-no-advance`)
      region.setAttribute(`data-${prefix}-scroll`, 'true')
      assert.equal(resolvePlayerWheelIntent(region, viewport, 0, 45), 'contain')
      region.setAttribute(`data-${prefix}-overscroll`, 'handoff')
      assert.equal(resolvePlayerWheelIntent(region, viewport, 0, 45), 'player')
    }
  }
  finally {
    player.destroy()
    await window.happyDOM.abort()
  }
  assert.ok(host.matches('.pptist-player-host.existing'))
  assert.equal(host.matches('.xslide-player-host,.extra'), false)
})

test('tables render distinct row heights and fall back for legacy or missing entries', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const row = (id: string) => [{ id, text: id, colspan: 1, rowspan: 1 }]
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5,
    slides: [{ id: 'one', elements: [
      { id: 'individual', type: 'table', left: 0, top: 0, width: 200, height: 140, data: [row('a'), row('b'), row('c')], colWidths: [1], cellMinHeight: 30, rowHeights: [80, 40] },
      { id: 'legacy', type: 'table', left: 250, top: 0, width: 200, height: 60, data: [row('d'), row('e')], colWidths: [1], cellMinHeight: 30 },
    ] }],
  })
  const rows = (id: string) => Array.from(host.querySelectorAll<HTMLElement>(`[data-pptist-element-id="${id}"] tr`))
  assert.deepEqual(rows('individual').map(row => row.style.height), ['80px', '40px', '30px'])
  assert.deepEqual(rows('legacy').map(row => row.style.height), ['30px', '30px'])
  assert.equal((rows('individual')[0].querySelector('.pptist-player-cell-text') as HTMLElement).style.minHeight, '76px')
  player.destroy()
  await window.happyDOM.abort()
})

test('standalone navigation completes slide transitions and Morph', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const element = (id: string, left: number) => ({
    id, type: 'text', left, top: 10, width: 200, height: 60, rotate: 0,
    name: '!!title', content: '<p>Morph</p>',
  })
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      { id: 'one', elements: [element('one-title', 10)] },
      { id: 'two', transition: { type: 'morph', duration: 1, morph: { mode: 'byObject' } }, elements: [element('two-title', 300)] },
    ],
  })
  await player.next()
  assert.equal(player.state.slideIndex, 1)
  assert.equal(host.querySelectorAll('.pptist-player-slide').length, 1)
  await player.previous()
  assert.equal(player.state.slideIndex, 0)
  assert.equal(host.querySelectorAll('.pptist-player-slide').length, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('Morph keeps the target shape path and cleans segmented text after playback', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      {
        id: 'one',
        elements: [
          { id: 'shape-one', morphKey: 'shape', type: 'shape', left: 10, top: 10, width: 100, height: 100, rotate: 0, viewBox: [100, 100], path: 'M0 0L100 0L100 100Z', fill: '#f00' },
          { id: 'text-one', morphKey: 'text', type: 'text', left: 150, top: 10, width: 220, height: 80, rotate: 0, content: '<p>文字</p>', defaultColor: '#f00' },
        ],
      },
      {
        id: 'two',
        transition: { type: 'morph', duration: 20, morph: { mode: 'byChar' } },
        elements: [
          { id: 'shape-two', morphKey: 'shape', type: 'shape', left: 30, top: 30, width: 140, height: 90, rotate: 0, viewBox: [100, 100], path: 'M0 10L90 0L100 100Z', fill: '#00f' },
          { id: 'text-two', morphKey: 'text', type: 'text', left: 180, top: 30, width: 240, height: 80, rotate: 0, content: '<p>文字增加</p>', defaultColor: '#00f' },
        ],
      },
    ],
  })

  await player.next()
  assert.equal(host.querySelector('.pptist-player-element svg path')?.getAttribute('d'), 'M0 10L90 0L100 100Z')
  assert.equal(host.querySelector('.pptist-player-text')?.textContent, '文字增加')
  assert.equal(host.querySelector('[data-pptist-morph-segment]'), null)
  player.destroy()
  await window.happyDOM.abort()
})

test('shape path Morph leaves unchanged embedded text off the compositor', async t => {
  const { window, host } = installDom()
  const animatedNodes: Element[] = []
  Object.defineProperty(window, 'CSS', {
    configurable: true,
    value: { supports: () => true },
  })
  mockAnimate(t, window.Element.prototype, {
    configurable: true,
    value(this: Element) {
      animatedNodes.push(this)
      return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
    },
  })
  const { createPresentationPlayer } = await import('../src/index')
  const shape = (id: string, path: string, fill: string) => ({
    id,
    morphKey: 'stable-shape',
    type: 'shape',
    left: 120,
    top: 80,
    width: 280,
    height: 140,
    rotate: 0,
    viewBox: [280, 140] as [number, number],
    path,
    fill,
    text: {
      content: '<p>保持稳定</p>',
      defaultFontName: 'Arial',
      defaultColor: '#222222',
      align: 'middle' as const,
    },
  })
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      { id: 'one', elements: [shape('shape-from', 'M0 0L280 0L280 140Z', '#4472c4')] },
      {
        id: 'two',
        transition: { type: 'morph', duration: 1, morph: { mode: 'byObject' } },
        elements: [shape('shape-to', 'M0 12L268 0L280 140Z', '#70ad47')],
      },
    ],
  })

  await player.next()
  const targetAnimations = animatedNodes.filter(node => (
    node as HTMLElement
  ).closest?.('[data-pptist-element-id="shape-to"]'))
  assert.ok(targetAnimations.some(node => node.tagName.toLowerCase() === 'path'))
  assert.equal(targetAnimations.every(node => node.tagName.toLowerCase() === 'path'), true)
  player.destroy()
  await window.happyDOM.abort()
})

test('first slide animation follows the slide-transition start rule', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const fadeIn = (id: string, elementId: string, trigger: 'click' | 'withPrevious' | 'afterPrevious') => ({
    id,
    target: { elementId },
    timing: { duration: 1, delay: 0, trigger },
    effect: { class: 'entrance' as const, canonical: { kind: 'fade' as const, phase: 'entrance' as const } },
  })
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      { id: 'one', elements: [] },
      {
        id: 'two',
        transition: { type: 'fade', duration: 1 },
        animationTimeline: {
          version: 1,
          animations: [
            fadeIn('automatic', 'automatic-element', 'withPrevious'),
            fadeIn('clicked', 'clicked-element', 'click'),
          ],
        },
        elements: [
          { id: 'automatic-element', type: 'text', left: 10, top: 10, width: 200, height: 60, rotate: 0, content: '<p>Automatic</p>' },
          { id: 'clicked-element', type: 'text', left: 10, top: 90, width: 200, height: 60, rotate: 0, content: '<p>Clicked</p>' },
        ],
      },
    ],
  })

  await player.next()
  assert.equal(player.state.slideIndex, 1)
  assert.equal(player.state.stepIndex, 1)
  assert.equal((host.querySelector('[data-pptist-element-id="automatic-element"]') as HTMLElement).style.visibility, 'visible')
  assert.equal((host.querySelector('[data-pptist-element-id="clicked-element"]') as HTMLElement).style.visibility, 'hidden')
  await player.next()
  assert.equal(player.state.stepIndex, 2)
  player.destroy()
  await window.happyDOM.abort()
})

test('the public player accepts JSON text and resolves linked media from its document base', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, JSON.stringify({
    schemaVersion: 2,
    width: 1000,
    height: 562.5,
    slides: [
      {
        id: 'one',
        elements: [{ id: 'image', type: 'image', left: 0, top: 0, width: 100, height: 100, src: './media/photo.png' }],
      },
      {
        id: 'two',
        transition: { type: 'fade', duration: 1 },
        elements: [{ id: 'title', type: 'text', left: 0, top: 0, width: 300, height: 60, content: '<p>Second</p>' }],
      },
    ],
  }), {
    resourceBaseUrl: 'https://cdn.example.test/decks/demo.json',
  })

  assert.equal((host.querySelector('img') as HTMLImageElement).src, 'https://cdn.example.test/decks/media/photo.png')
  assert.equal(player.state.slideCount, 2)
  await player.next()
  assert.equal(player.state.slideIndex, 1)
  assert.equal(host.querySelector('.pptist-player-text')?.textContent, 'Second')
  player.destroy()
  await window.happyDOM.abort()
})

test('numeric rich-text fragments are not activated as links', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'text',
        type: 'text',
        left: 0,
        top: 0,
        width: 500,
        height: 100,
        content: '<p><a href="1.7">1.7</a> <a href="90.3">3</a> <a href="https://example.test/help" data-pptist-link-origin="manual">帮助</a></p>',
      }],
    }],
  })

  const content = host.querySelector('.pptist-player-text') as HTMLElement
  assert.equal(content.textContent, '1.7 3 帮助')
  assert.equal(content.querySelectorAll('a').length, 1)
  assert.equal(content.querySelector('a')?.getAttribute('href'), 'https://example.test/help')
  player.destroy()
  await window.happyDOM.abort()
})

test('custom renderers can embed host webpage elements and release their resources', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  let cleanedUp = false
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'business-widget',
        type: 'webWidget',
        left: 100,
        top: 80,
        width: 320,
        height: 180,
        customData: { widgetTitle: '测试项目按钮' },
      }],
    }],
  }, {
    renderers: {
      webWidget({ element, container, onCleanup }) {
        const button = container.ownerDocument.createElement('button')
        button.dataset.testWidget = 'ready'
        button.textContent = String(element.customData?.widgetTitle)
        onCleanup(() => {
          cleanedUp = true
        })
        return button
      },
    },
  })

  assert.equal(host.querySelector('[data-test-widget="ready"]')?.textContent, '测试项目按钮')
  player.destroy()
  assert.equal(cleanedUp, true)
  await window.happyDOM.abort()
})

test('imported block arrows expose their geometric head interval to wipe playback', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const { measureDomAnimationWipeSnap } = await import('@xslide/presentation-core')
  const player = createPresentationPlayer(host, {
    width: 1280,
    height: 720,
    slides: [{
      id: 'one',
      elements: [
        {
          id: 'arrow',
          name: '箭头: 右 58',
          type: 'shape',
          left: 919.036,
          top: 281.973,
          width: 86.2,
          height: 14,
          rotate: 0,
          path: 'M 64.65 5.25 L 49.33995 0 L 49.33995 2.913435 L 0 2.913435 L 0 7.586565 L 49.33995 7.586565 L 49.33995 10.5 Z',
          viewBox: [64.65, 10.5],
          fill: '#1672b8',
        },
        {
          id: 'flipped-arrow',
          name: '箭头: 右 59',
          type: 'shape',
          left: 919.036,
          top: 310,
          width: 86.2,
          height: 14,
          rotate: 0,
          flipH: true,
          path: 'M 64.65 5.25 L 49.33995 0 L 49.33995 2.913435 L 0 2.913435 L 0 7.586565 L 49.33995 7.586565 L 49.33995 10.5 Z',
          viewBox: [64.65, 10.5],
          fill: '#1672b8',
        },
      ],
    }],
  })

  const root = host.querySelector('[data-pptist-element-id="arrow"]') as HTMLElement
  assert.equal(root.dataset.pptistArrowDirection, 'right')
  assert.equal(root.dataset.xslideArrowDirection, 'right')
  assert.equal(root.dataset.xslideArrowHeadBase, root.dataset.pptistArrowHeadBase)
  assert.ok(Math.abs(Number(root.dataset.pptistArrowHeadBase) - (49.33995 / 64.65)) < 0.000001)
  const snap = measureDomAnimationWipeSnap([root], 'left')
  assert.ok(snap)
  assert.ok(Math.abs(snap.start - (49.33995 / 64.65)) < 0.000001)
  assert.equal(snap.end, 1)
  assert.deepEqual(measureDomAnimationWipeSnap([root], 'up'), undefined)
  const legacyArrow = root.cloneNode(true) as HTMLElement
  legacyArrow.removeAttribute('data-xslide-arrow-direction')
  legacyArrow.removeAttribute('data-xslide-arrow-head-base')
  assert.deepEqual(measureDomAnimationWipeSnap([legacyArrow], 'left'), snap)

  const group = root.ownerDocument.createElement('div')
  group.appendChild(root.cloneNode(true))
  assert.deepEqual(measureDomAnimationWipeSnap([group], 'left'), undefined)
  assert.deepEqual(measureDomAnimationWipeSnap([root, root], 'left'), undefined)

  const flipped = host.querySelector('[data-pptist-element-id="flipped-arrow"]') as HTMLElement
  assert.equal(flipped.dataset.pptistArrowDirection, 'left')
  assert.ok(Math.abs(Number(flipped.dataset.pptistArrowHeadBase) - (1 - 49.33995 / 64.65)) < 0.000001)
  const flippedSnap = measureDomAnimationWipeSnap([flipped], 'right')
  assert.ok(flippedSnap)
  assert.ok(Math.abs(flippedSnap.start - (49.33995 / 64.65)) < 0.000001)
  assert.equal(flippedSnap.end, 1)

  player.destroy()
  await window.happyDOM.abort()
})

test('registered widgets expose requirements and contain long-page wheel input by default', async () => {
  const { window, host } = installDom()
  const {
    createPresentationPlayer,
    definePresentationWidget,
    inspectPresentationRequirements,
  } = await import('../src/index')
  const document: PlayerDocument = {
    schemaVersion: 3,
    width: 1000,
    height: 562.5,
    slides: [
      {
        id: 'one',
        elements: [{
          id: 'long-widget',
          type: 'widget',
          name: '课程大纲',
          widgetId: 'widget-auto-1',
          widgetVersion: '^1',
          widgetProps: { title: '课程目录' },
          widgetScroll: { mode: 'document', overscroll: 'contain', scrollbar: 'auto', intrinsicHeight: 720 },
          left: 100,
          top: 80,
          width: 320,
          height: 180,
        }],
      },
      { id: 'two', elements: [] },
    ],
  }
  const widgets = {
    '课程大纲': definePresentationWidget({
      id: '课程大纲',
      version: '1.4.0',
      render({ container, props }) {
        const content = container.ownerDocument.createElement('button')
        content.textContent = String(props.title)
        return content
      },
    }),
  }
  const report = inspectPresentationRequirements(document, widgets)
  assert.equal(report.compatible, true)
  assert.equal(report.requirements[0].widgetId, 'widget-auto-1')
  assert.equal(report.requirements[0].occurrences[0].name, '课程大纲')
  assert.deepEqual(report.requirements[0].occurrences[0].bounds, {
    left: 100,
    top: 80,
    width: 320,
    height: 180,
  })
  assert.equal(report.requirements[0].occurrences[0].scrollMode, 'document')
  assert.equal(report.requirements[0].occurrences[0].overscroll, 'contain')
  assert.equal(report.requirements[0].occurrences[0].scrollbar, 'auto')

  const player = createPresentationPlayer(host, document, {
    widgets,
    wheel: { threshold: 20 },
  })
  const viewport = host.querySelector('[data-pptist-scroll="true"]') as HTMLElement
  const content = viewport.querySelector('.pptist-player-widget-content') as HTMLElement
  assert.equal(viewport.tabIndex, 0)
  assert.equal(viewport.dataset.pptistScrollbar, 'auto')
  assert.equal(content.style.minHeight, '720px')
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, value: 180 },
    scrollHeight: { configurable: true, value: 500 },
  })
  viewport.scrollTop = 40
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 0)

  viewport.scrollTop = 320
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 0)

  const playerViewport = host.querySelector('.pptist-player-viewport') as HTMLElement
  playerViewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('widgets without scroll configuration stay fixed and keep wheel input away from the player', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    schemaVersion: 4,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'fixed-widget',
        type: 'widget',
        widgetId: 'fixed-widget',
        left: 0,
        top: 0,
        width: 300,
        height: 180,
      }],
    }, { id: 'two', elements: [] }],
  }, {
    wheel: { threshold: 20 },
    widgets: {
      'fixed-widget': definePresentationWidget({ id: 'fixed-widget', render() {} }),
    },
  })
  const viewport = host.querySelector('.pptist-player-widget-fit') as HTMLElement
  assert.equal(viewport.dataset.pptistScroll, 'false')
  assert.equal(viewport.dataset.pptistOverscroll, 'contain')
  assert.equal(viewport.dataset.pptistScrollbar, 'hidden')

  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 0)

  const playerViewport = host.querySelector('.pptist-player-viewport') as HTMLElement
  playerViewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('fit widgets center their intrinsic surface without exposing scrollbars', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    schemaVersion: 3,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'fit-widget',
        type: 'widget',
        widgetId: 'dashboard',
        widgetScroll: { mode: 'fit', intrinsicWidth: 800, intrinsicHeight: 600 },
        left: 0,
        top: 0,
        width: 400,
        height: 200,
      }],
    }],
  }, {
    widgets: {
      dashboard: definePresentationWidget({ id: 'dashboard', render() {} }),
    },
  })
  const viewport = host.querySelector('.pptist-player-widget-fit') as HTMLElement
  const content = viewport.querySelector('.pptist-player-widget-content') as HTMLElement
  assert.equal(viewport.dataset.pptistScroll, 'false')
  assert.equal(content.style.left, '50%')
  assert.equal(content.style.top, '50%')
  assert.equal(content.style.transform, 'translate(-50%, -50%) scale(0.3333333333333333)')
  player.destroy()
  await window.happyDOM.abort()
})

test('internal widgets preserve native nested scrolling before boundary handoff', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    schemaVersion: 3,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'internal-widget',
        type: 'widget',
        widgetId: 'nested-scroll',
        widgetScroll: { mode: 'internal', overscroll: 'handoff' },
        left: 0,
        top: 0,
        width: 300,
        height: 180,
      }],
    }, { id: 'two', elements: [] }],
  }, {
    wheel: { threshold: 20 },
    widgets: {
      'nested-scroll': definePresentationWidget({
        id: 'nested-scroll',
        render({ container }) {
          const nested = container.ownerDocument.createElement('div')
          nested.dataset.testNestedScroll = 'true'
          nested.style.overflowY = 'auto'
          nested.style.height = '100px'
          return nested
        },
      }),
    },
  })
  const nested = host.querySelector('[data-test-nested-scroll="true"]') as HTMLElement
  Object.defineProperties(nested, {
    clientHeight: { configurable: true, value: 100 },
    scrollHeight: { configurable: true, value: 300 },
  })
  nested.scrollTop = 50
  nested.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 0)

  nested.scrollTop = 200
  nested.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('widget inspection reports missing implementations and onReveal waits for entrance playback', async () => {
  const { window, host } = installDom()
  const {
    createPresentationPlayer,
    definePresentationWidget,
    inspectPresentationRequirements,
  } = await import('../src/index')
  const document: PlayerDocument = {
    schemaVersion: 3,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{
        id: 'deferred-widget',
        type: 'widget',
        widgetId: 'deferred',
        widgetMountPolicy: 'onReveal',
        left: 0,
        top: 0,
        width: 300,
        height: 160,
      }],
      animationTimeline: {
        version: 1,
        animations: [{
          id: 'show-widget',
          target: { elementId: 'deferred-widget' },
          timing: { duration: 0, delay: 0, trigger: 'click' },
          effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } },
        }],
      },
    }],
  }
  const missing = inspectPresentationRequirements(document)
  assert.equal(missing.compatible, false)
  assert.equal(missing.issues[0].code, 'missing-widget')

  let mounts = 0
  const player = createPresentationPlayer(host, document, {
    widgets: {
      deferred: definePresentationWidget({
        id: 'deferred',
        render() {
          mounts += 1
        },
      }),
    },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mounts, 0)
  await player.next()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(mounts, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('unavailable widgets show approved static posters without hiding compatibility issues', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget, inspectPresentationRequirements } = await import('../src/index')
  const document: PlayerDocument = {
    schemaVersion: 5, width: 1000, height: 562.5,
    slides: [{ id: 'one', elements: [{
      id: 'results', type: 'widget', name: '课堂成果', widgetId: 'course-results', widgetVersion: '2.0.0',
      poster: './results.webp', left: 0, top: 0, width: 400, height: 240,
    }] }],
  }
  const issues: string[] = []
  const resources: string[] = []
  let mounts = 0
  const options = {
    onWidgetIssue: (issue: { code: string }) => issues.push(issue.code),
    resolveResourceUrl: (url: string, kind: string) => {
      resources.push(`${kind}:${url}`)
      return 'https://example.test/results.webp'
    },
  }
  let player = createPresentationPlayer(host, document, options)
  const poster = host.querySelector<HTMLImageElement>('.pptist-player-widget-poster')!
  assert.equal(poster.src, 'https://example.test/results.webp')
  assert.equal(poster.alt, '课堂成果（静态预览）')
  assert.equal(poster.style.objectFit, 'contain')
  assert.equal(host.querySelector('[data-pptist-interactive]'), null)
  assert.ok(issues.includes('missing-widget'))
  assert.ok(resources.includes('poster:./results.webp'))
  assert.equal(inspectPresentationRequirements(document).compatible, false)
  player.destroy()

  player = createPresentationPlayer(host, document, { ...options, resolveResourceUrl: () => null })
  assert.equal(host.querySelector('img'), null)
  player.destroy()

  const definition = (version: string) => definePresentationWidget({
    id: 'course-results', version,
    render() {
      mounts += 1
    },
  })
  issues.length = 0
  player = createPresentationPlayer(host, document, { ...options, widgets: { 'course-results': definition('1.0.0') } })
  assert.ok(host.querySelector('.pptist-player-widget-poster'))
  assert.equal(mounts, 0)
  assert.ok(issues.includes('version-mismatch'))
  player.destroy()

  resources.length = 0
  player = createPresentationPlayer(host, document, { ...options, widgets: { 'course-results': definition('2.0.0') } })
  assert.equal(host.querySelector('.pptist-player-widget-poster'), null)
  assert.equal(mounts, 1)
  assert.deepEqual(resources, [])
  player.destroy()
  await window.happyDOM.abort()
})

test('widget whole and internal animations share steps and restore their state on seek', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget, inspectPresentationRequirements } = await import('../src/index')
  const document: PlayerDocument = {
    schemaVersion: 5,
    width: 1000,
    height: 562.5,
    slides: [{
      id: 'one',
      elements: [{ id: 'widget', type: 'widget', widgetId: 'dashboard', widgetMountPolicy: 'onReveal', left: 0, top: 0, width: 300, height: 150 }],
      animationTimeline: {
        version: 1,
        animations: [
          { id: 'whole', target: { elementId: 'widget' }, timing: { duration: 0, delay: 0, trigger: 'click' }, effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } } },
          { id: 'title', target: { elementId: 'widget', widgetPart: 'title' }, timing: { duration: 0, delay: 0, trigger: 'click' }, effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } } },
          { id: 'chart', target: { elementId: 'widget', widgetPart: 'chart' }, timing: { duration: 0, delay: 0, trigger: 'withPrevious' }, effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } } },
          { id: 'exit-title', target: { elementId: 'widget', widgetPart: 'title' }, timing: { duration: 0, delay: 0, trigger: 'click' }, effect: { class: 'exit', canonical: { kind: 'appear', phase: 'exit' } } },
          { id: 'reenter-title', target: { elementId: 'widget', widgetPart: 'title' }, timing: { duration: 0, delay: 0, trigger: 'click' }, effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } } },
        ],
      },
    }],
  }
  let mounts = 0
  let cleanups = 0
  const widgets = {
    dashboard: definePresentationWidget({
      id: 'dashboard',
      render({ content, onCleanup }) {
        mounts += 1
        for (const name of ['title', 'chart']) {
          const part = content.ownerDocument.createElement('div')
          if (name === 'title') part.dataset.xslideWidgetPart = name
          else part.dataset.pptistWidgetPart = name
          part.textContent = name
          content.appendChild(part)
        }
        onCleanup(() => cleanups += 1)
      },
    }),
  }
  const occurrence = inspectPresentationRequirements(document, widgets).requirements[0].occurrences[0]
  assert.deepEqual(occurrence.animationParts, ['title', 'chart'])
  assert.equal(occurrence.animationId, 'whole')
  const player = createPresentationPlayer(host, document, { widgets })
  const part = (name: string) => host.querySelector<HTMLElement>(`[data-xslide-widget-part="${name}"],[data-pptist-widget-part="${name}"]`)!
  assert.equal(mounts, 1)
  assert.equal((host.querySelector('[data-pptist-element-id="widget"]') as HTMLElement).style.visibility, 'hidden')
  assert.equal(part('title').style.visibility, 'hidden')
  assert.equal(part('chart').style.visibility, 'hidden')
  await player.next()
  assert.equal((host.querySelector('[data-pptist-element-id="widget"]') as HTMLElement).style.visibility, 'visible')
  assert.equal(part('title').style.visibility, 'hidden')
  await player.next()
  assert.equal(part('title').style.visibility, 'visible')
  assert.equal(part('chart').style.visibility, 'visible')
  await player.previous()
  assert.equal(part('title').style.visibility, 'hidden')
  assert.equal(part('chart').style.visibility, 'hidden')
  player.goToStep(0, 2)
  assert.equal(part('title').style.visibility, 'visible')
  assert.equal(part('chart').style.visibility, 'visible')
  await player.next()
  assert.equal(part('title').style.visibility, 'hidden')
  assert.equal(part('chart').style.visibility, 'visible')
  player.destroy()
  assert.equal(cleanups, mounts)
  await window.happyDOM.abort()
})

test('widget business state survives navigation but ignores stale writes and resets on document load', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const contexts: PlayerWidgetRendererContext[] = []
  const notifications: Array<{ mount: number; event: PlayerWidgetPlaybackEvent }> = []
  const widget = (id: string) => ({ id, type: 'widget', widgetId: 'counter', widgetStateKey: 'shared', left: 0, top: 0, width: 100, height: 100 })
  const document: PlayerDocument = {
    width: 1000, height: 562.5,
    slides: [
      {
        id: 'one', elements: [widget('first')],
        animationTimeline: { version: 1, animations: [{
          id: 'show', target: { elementId: 'first' },
          timing: { duration: 0, delay: 0, trigger: 'click' },
          effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } },
        }] },
      },
      { id: 'two', elements: [widget('second')], transition: { type: 'none', duration: 0 } },
    ],
  }
  const widgets = { counter: definePresentationWidget({
    id: 'counter',
    render(context) {
      const mount = contexts.push(context) - 1
      context.onPlaybackChange(event => notifications.push({ mount, event }))
      context.onCleanup(() => context.setState(999))
    },
  }) }
  const player = createPresentationPlayer(host, document, { widgets })
  const first = contexts[0]
  assert.equal(first.getState(), undefined)
  first.setState({ count: 3 })
  await player.next()
  assert.deepEqual(notifications.map(item => [item.mount, item.event.reason, item.event.stepIndex, item.event.animationIds]), [
    [0, 'restore', 0, []], [0, 'advance', 1, ['show']],
  ])
  await player.previous()
  assert.deepEqual(contexts[1].getState(), { count: 3 })
  assert.equal(notifications.at(-1)?.event.reason, 'restore')
  assert.equal(notifications.at(-1)?.event.stepIndex, 0)
  first.setState({ count: -1 })
  player.goToStep(0, 1)
  assert.deepEqual(contexts[2].getState(), { count: 3 })
  assert.equal(notifications.at(-1)?.event.stepIndex, 1)
  player.goTo(1)
  assert.deepEqual(contexts[3].getState(), { count: 3 })
  contexts[2].setState({ count: -2 })
  contexts[3].setState({ count: 4 })
  player.goToStep(0, 1)
  assert.deepEqual(contexts[4].getState(), { count: 4 })
  player.load(document)
  assert.equal(contexts[5].getState(), undefined)
  contexts[4].setState({ count: -3 })
  assert.equal(contexts[5].getState(), undefined)
  player.destroy()
  await window.happyDOM.abort()
})

test('widget playback events report automatic entry steps and external state can outlive a player', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const values = new Map<string, unknown>()
  const events: PlayerWidgetPlaybackEvent[] = []
  let context: PlayerWidgetRendererContext | undefined
  const document: PlayerDocument = {
    width: 1000, height: 562.5,
    slides: [
      { id: 'one', elements: [] },
      {
        id: 'two', transition: { type: 'none', duration: 0 },
        elements: [{ id: 'widget', type: 'widget', widgetId: 'demo', widgetStateKey: 'external', left: 0, top: 0, width: 100, height: 100 }],
        animationTimeline: { version: 1, animations: [
          { id: 'a', target: { elementId: 'widget' }, timing: { duration: 0, delay: 0, trigger: 'withPrevious' }, effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } } },
          { id: 'b', target: { elementId: 'widget' }, timing: { duration: 0, delay: 0, trigger: 'afterPrevious' }, effect: { class: 'emphasis', canonical: { kind: 'pulse', phase: 'emphasis' } } },
        ] },
      },
    ],
  }
  const options = {
    widgetStateStore: { get: (key: string) => values.get(key), set: (key: string, value: unknown) => {
      values.set(key, value)
    } },
    widgets: { demo: definePresentationWidget({ id: 'demo', render(widgetContext) {
      context = widgetContext
      widgetContext.onPlaybackChange(event => events.push(event))
    } }) },
  }
  const player = createPresentationPlayer(host, document, options)
  await player.next()
  assert.deepEqual(events.map(event => [event.reason, event.stepIndex, event.animationIds]), [
    ['restore', 0, []], ['advance', 1, ['a']], ['advance', 2, ['b']],
  ])
  context!.setState({ selected: 'A' })
  player.destroy()
  const restored = createPresentationPlayer(host, document, { ...options, startIndex: 1 })
  assert.deepEqual(context!.getState(), { selected: 'A' })
  assert.equal(events.at(-1)?.reason, 'restore')
  restored.destroy()
  await window.happyDOM.abort()
})

test('a missing widget part warns without animating the entire component', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer, definePresentationWidget } = await import('../src/index')
  const issues: string[] = []
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5,
    slides: [{
      id: 'one',
      elements: [{ id: 'widget', type: 'widget', widgetId: 'dashboard', left: 0, top: 0, width: 100, height: 100 }],
      animationTimeline: { version: 1, animations: [{
        id: 'missing', target: { elementId: 'widget', widgetPart: 'a"]' },
        timing: { duration: 0, delay: 0, trigger: 'click' },
        effect: { class: 'entrance', canonical: { kind: 'appear', phase: 'entrance' } },
      }] },
    }],
  }, {
    widgets: { dashboard: definePresentationWidget({ id: 'dashboard', render() {} }) },
    onWidgetIssue: issue => issues.push(issue.code),
  })
  assert.deepEqual(issues, ['missing-animation-part'])
  const root = host.querySelector<HTMLElement>('[data-pptist-element-id="widget"]')!
  assert.notEqual(root.style.visibility, 'hidden')
  await player.next()
  assert.notEqual(root.style.visibility, 'hidden')
  player.destroy()
  await window.happyDOM.abort()
})

test('document-scoped keyboard and wheel controls advance exactly once per gesture', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const slides = ['one', 'two', 'three'].map((id, index) => ({
    id,
    elements: [{ id: `text-${id}`, type: 'text', left: 0, top: 0, width: 200, height: 60, content: `<p>${index + 1}</p>` }],
  }))
  const player = createPresentationPlayer(host, { width: 1000, height: 562.5, slides }, {
    keyboard: true,
    keyboardScope: 'document',
    wheel: { threshold: 30, idleResetMs: 80 },
  })

  window.document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 1)

  const viewport = host.querySelector('.pptist-player-viewport') as HTMLElement
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 50, bubbles: true, cancelable: true }) as unknown as Event)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 2)

  player.destroy()
  await window.happyDOM.abort()
})

test('unchanged Morph objects do not receive no-op compositor animations', async t => {
  const { window, host } = installDom()
  const animatedNodes: HTMLElement[] = []
  mockAnimate(t, window.HTMLElement.prototype, {
    configurable: true,
    value(this: HTMLElement) {
      animatedNodes.push(this)
      return { finished: Promise.resolve(), cancel() {} } as unknown as Animation
    },
  })
  const { createPresentationPlayer } = await import('../src/index')
  const element = (id: string) => ({
    id,
    morphKey: 'static-title',
    type: 'text',
    left: 120,
    top: 80,
    width: 320,
    height: 60,
    rotate: 0,
    content: '<p>保持不变</p>',
    defaultColor: '#222222',
  })
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      { id: 'one', elements: [element('from-title')] },
      {
        id: 'two',
        transition: { type: 'morph', duration: 1, morph: { mode: 'byObject' } },
        elements: [element('to-title')],
      },
    ],
  })

  await player.next()
  assert.equal(player.state.slideIndex, 1)
  assert.equal(animatedNodes.some(node => !!node.closest('[data-pptist-element-id="to-title"]')), false)
  player.destroy()
  await window.happyDOM.abort()
})

test('wheel navigation finishes one animation step at a time without skipping the slide', async t => {
  const { window, host } = installDom()
  mockAnimate(t, window.HTMLElement.prototype, {
    configurable: true,
    value() {
      let finish!: () => void
      const finished = new Promise<void>(resolve => {
        finish = resolve
      })
      return { finished, cancel: finish } as unknown as Animation
    },
  })
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    width: 1000,
    height: 562.5,
    slides: [
      { id: 'one', elements: [{ id: 'one-text', type: 'text', left: 0, top: 0, width: 200, height: 60, content: '<p>1</p>' }] },
      {
        id: 'two',
        transition: { type: 'fade', duration: 5000 },
        animationTimeline: {
          version: 1,
          animations: [
            {
              id: 'two-first-entrance',
              target: { elementId: 'two-first' },
              timing: { duration: 1000, delay: 0, trigger: 'click' },
              effect: { class: 'entrance', canonical: { kind: 'fade', phase: 'entrance' } },
            },
            {
              id: 'two-second-entrance',
              target: { elementId: 'two-second' },
              timing: { duration: 1000, delay: 0, trigger: 'click' },
              effect: { class: 'entrance', canonical: { kind: 'fade', phase: 'entrance' } },
            },
          ],
        },
        elements: [
          { id: 'two-first', type: 'text', left: 0, top: 0, width: 200, height: 60, content: '<p>2A</p>' },
          { id: 'two-second', type: 'text', left: 0, top: 80, width: 200, height: 60, content: '<p>2B</p>' },
        ],
      },
      {
        id: 'three',
        elements: [{ id: 'three-text', type: 'text', left: 0, top: 0, width: 200, height: 60, content: '<p>3</p>' }],
      },
    ],
  }, { wheel: { threshold: 1, idleResetMs: 50 } })

  const pendingTransition = player.next()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(player.state.slideIndex, 1)

  const viewport = host.querySelector('.pptist-player-viewport') as HTMLElement
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }) as unknown as Event)
  assert.equal(player.state.slideIndex, 1)
  assert.equal(player.state.stepIndex, 0)
  assert.equal((host.querySelector('[data-pptist-element-id="two-first"]') as HTMLElement).style.visibility, 'hidden')
  assert.equal((host.querySelector('[data-pptist-element-id="two-second"]') as HTMLElement).style.visibility, 'hidden')

  await pendingTransition
  await new Promise(resolve => setTimeout(resolve, 60))
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }) as unknown as Event)
  assert.equal(player.state.slideIndex, 1)
  assert.equal(player.state.stepIndex, 1)
  assert.equal((host.querySelector('[data-pptist-element-id="two-first"]') as HTMLElement).style.visibility, 'visible')
  assert.equal((host.querySelector('[data-pptist-element-id="two-second"]') as HTMLElement).style.visibility, 'hidden')

  await new Promise(resolve => setTimeout(resolve, 60))
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }) as unknown as Event)
  assert.equal(player.state.slideIndex, 1)
  assert.equal(player.state.stepIndex, 2)
  assert.equal((host.querySelector('[data-pptist-element-id="two-second"]') as HTMLElement).style.visibility, 'visible')

  await new Promise(resolve => setTimeout(resolve, 60))
  viewport.dispatchEvent(new window.WheelEvent('wheel', { deltaY: 10, bubbles: true, cancelable: true }) as unknown as Event)
  assert.equal(player.state.slideIndex, 2)
  assert.equal(host.querySelector('.pptist-player-text')?.textContent, '3')
  player.destroy()
  await window.happyDOM.abort()
})

test('automatic navigation and Home/End skip hidden slides without renumbering links', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5, schemaVersion: 6,
    slides: Array.from({ length: 5 }, (_, i) => ({ id: String(i), elements: [], hidden: i % 2 === 0 })),
  }, { keyboard: true, keyboardScope: 'document' })
  assert.equal(player.state.slideIndex, 1)
  assert.equal((await player.next()).slideIndex, 3)
  assert.equal((await player.previous()).slideIndex, 1)
  assert.equal(player.goTo(2).slideIndex, 2)
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End' }))
  assert.equal(player.state.slideIndex, 3)
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home' }))
  assert.equal(player.state.slideIndex, 1)
  player.destroy()
  await window.happyDOM.abort()
})

test('all-hidden decks require explicit preview and failed loads leave no orphan controls', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const deck = { width: 100, height: 50, slides: [{ id: 'private', hidden: true, elements: [] }] }
  assert.throws(() => createPresentationPlayer(host, deck), /No visible slides/)
  assert.equal(host.childElementCount, 0)
  const player = createPresentationPlayer(host, deck, { startIndex: 0 })
  assert.equal(host.querySelector('.pptist-player-slide')?.getAttribute('data-pptist-slide-id'), 'private')
  player.destroy()
  player.goTo(0)
  assert.equal(host.childElementCount, 0)
  await window.happyDOM.abort()
})

test('live navigation reports its starting cursor once, seeks and restores stay silent', async () => {
  const { window, host } = installDom()
  const { createPresentationPlayer } = await import('../src/index')
  const events: string[] = []
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5, slides: [{ id: 'a', elements: [] }, { id: 'b', elements: [] }],
  }, { onNavigationStart: intent => events.push(intent.type + ':' + intent.from.slideIndex) })
  await player.next()
  await player.previous()
  player.goTo(1)
  player.goToStep(0, 0)
  assert.deepEqual(events, ['next:0', 'previous:1', 'goTo:0'])
  player.destroy()
  await window.happyDOM.abort()
})
