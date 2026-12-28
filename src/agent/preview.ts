import { toPng } from 'html-to-image'
import { createPresentationPlayer } from 'xslide-presentation-player'
import type { PresentationContent } from '@/types/cloud'
import { createExportImageResolver } from '@/utils/exportImage'
import { AgentEditError } from './operations'

export const renderAgentPreview = async (source: PresentationContent, params: { slideIndex?: number, stepIndex?: number, width?: number } = {}) => {
  const slideIndex = params.slideIndex ?? source.lastSlideIndex ?? 0
  const width = params.width ?? 1600
  if (!Number.isInteger(slideIndex) || slideIndex < 0 || slideIndex >= source.slides.length) throw new AgentEditError('invalid_slide_index')
  if (!Number.isFinite(width) || width < 320 || width > 2048) throw new AgentEditError('invalid_preview_width')
  if (params.stepIndex !== undefined && (!Number.isInteger(params.stepIndex) || params.stepIndex < 0)) throw new AgentEditError('invalid_step_index')
  const content = JSON.parse(JSON.stringify(source)) as PresentationContent
  const slide = content.slides[slideIndex]
  const resolveImage = createExportImageResolver()
  // Embed the exact image bytes before capture, including media without CORS.
  // The normal renderer and player remain responsible for layout and animation.
  if (slide.background?.image) slide.background.image.src = await resolveImage(slide.background.image.src)
  for (const element of slide.elements) {
    if (element.type === 'image') element.src = await resolveImage(element.src)
    if (element.type === 'shape' && element.pattern) element.pattern = await resolveImage(element.pattern)
    if ((element.type === 'video' || element.type === 'widget') && element.poster) element.poster = await resolveImage(element.poster)
    if (element.type === 'video' || element.type === 'audio') element.autoplay = false
  }
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  Object.assign(host.style, { position: 'fixed', left: '-30000px', top: '0', width: `${content.width}px`, height: `${content.height}px`, pointerEvents: 'none' })
  document.body.appendChild(host)
  const issues: string[] = []
  const player = createPresentationPlayer(host, content, {
    fit: 'none', startIndex: slideIndex, keyboard: false, wheel: false, clickToAdvance: false,
    onUnsupportedElement: element => issues.push(`Unsupported element: ${element.id}`),
    onWidgetIssue: issue => issues.push(`Widget: ${JSON.stringify(issue)}`),
  })
  try {
    const state = player.goToStep(slideIndex, params.stepIndex ?? Number.MAX_SAFE_INTEGER)
    await Promise.race([document.fonts.ready, new Promise(done => setTimeout(done, 5000))])
    await Promise.all([...host.querySelectorAll('img')].map(image => image.decode().catch(() => {
      issues.push(`Image failed: ${image.getAttribute('src')?.slice(0, 100)}`)
    })))
    const canvas = host.querySelector<HTMLElement>('.xslide-player-canvas')!
    const textOverflowElementIds: string[] = []
    for (const root of host.querySelectorAll<HTMLElement>('[data-xslide-element-id]')) {
      const content = root.querySelector<HTMLElement>('.xslide-player-text,.xslide-player-shape-text')
      if (!content) continue
      const range = document.createRange()
      range.selectNodeContents(content)
      const textBounds = range.getBoundingClientRect()
      const rootBounds = root.getBoundingClientRect()
      // Shapes intentionally render their text through a separate SVG transform.
      // Measure its paint box, not the shape's local path box.
      const bounds = content.classList.contains('xslide-player-shape-text') ? content.getBoundingClientRect() : textBounds
      const outside = bounds.bottom > rootBounds.bottom + 1 || bounds.top < rootBounds.top - 1 || bounds.right > rootBounds.right + 1 || bounds.left < rootBounds.left - 1
      if (outside || content.scrollWidth > content.clientWidth + 1) textOverflowElementIds.push(root.dataset.xslideElementId!)
      range.detach()
    }
    const image = await toPng(canvas, {
      width: content.width, height: content.height,
      canvasWidth: width, canvasHeight: Math.round(width * content.height / content.width),
      pixelRatio: 1, skipFonts: true,
      style: { transform: 'none' },
    })
    const overflow = source.slides[slideIndex].elements.filter(element => {
      const height = 'height' in element ? element.height : Math.abs(element.end[1] - element.start[1])
      return element.left < 0 || element.top < 0 || element.left + element.width > source.width || element.top + height > source.height
    }).map(element => element.id)
    return { image, mimeType: 'image/png', width, height: Math.round(width * content.height / content.width), slideIndex, stepIndex: state.stepIndex, issues, overflowElementIds: overflow, textOverflowElementIds }
  }
  finally {
    player.destroy()
    host.remove()
  }
}
