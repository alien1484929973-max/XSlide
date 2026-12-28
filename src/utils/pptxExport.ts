import JSZip from 'jszip'
import { graphic, init } from 'echarts/core'
import type { EChartsOption } from 'echarts'
import {
  embedXSlidePresentationDocument,
  editorTurningModeTransition,
  resolvePptxExportTimeline,
  writePptxTiming,
  writePptxTransition,
} from '@xslide/presentation-core'
import type { PresentationContent } from '@/types/cloud'
import type { PPTChartElement, Slide, TextInset } from '@/types/slides'

export const xslidePptxObjectName = (elementId: string) => `xslide:${elementId}`

// PptxGenJS 3.x writes text margins as left/right/bottom/top, unlike table margins.
export const exportPptxTextMargin = ([top, right, bottom, left]: TextInset, ratio: number): TextInset =>
  [left / ratio, right / ratio, bottom / ratio, top / ratio]

// PptxGenJS 3 has no native funnel chart. Render the same options as the player
// at their final state. The original data stays in the embedded document.
export const renderPptxChartImage = (element: PPTChartElement, option: EChartsOption) => {
  const { width, height, fill, outline } = element
  const chart = init(null, null, { renderer: 'svg', ssr: true, width, height })
  try {
    chart.setOption({ ...option, animation: false, backgroundColor: fill })
    if (outline?.width) {
      const lineWidth = outline.width
      chart.getZr().add(new graphic.Rect({
        shape: { x: lineWidth / 2, y: lineWidth / 2, width: width - lineWidth, height: height - lineWidth },
        style: { fill: 'none', stroke: outline.color || '#d14424', lineWidth, lineDash: outline.style },
      }))
    }
    const bytes = new TextEncoder().encode(chart.renderToSVGString())
    return 'data:image/svg+xml;base64,' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
  }
  finally {
    chart.dispose()
  }
}

const children = (node: Element) => Array.from(node.childNodes).filter((item): item is Element => item.nodeType === 1)
const direct = (node: Element, name: string) => children(node).find(child => child.localName === name)
const nv = (node: Element) => node.getElementsByTagName('p:cNvPr')[0]

// PptxGenJS emits custom geometry and its text as consecutive shapes.
// Move the text body into its owner before assigning animation targets.
const prepareNativeObjects = (xml: string, slide: Slide) => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const tree = doc.getElementsByTagName('p:spTree')[0]
  const ids = new Map<string, string>()
  const groups = new Map<string, string>()
  if (!tree) return { xml, ids, groups }
  let changed = false
  let nextId = 1
  const objects = new Map<string, Element>()
  for (const node of children(tree)) {
    const props = nv(node)
    const name = props?.getAttribute('name') || ''
    const id = props?.getAttribute('id')
    if (!id) continue
    nextId = Math.max(nextId, Number(id) || 0)
    if (!name.startsWith('xslide:')) continue
    objects.set(name, node)
    const elementId = name.slice('xslide:'.length)
    if (!elementId.includes(':')) ids.set(elementId, id)
  }
  const members = new Map<string, string[]>()
  for (const el of slide.elements) {
    const shape = objects.get(xslidePptxObjectName(el.id))
    if (el.type === 'text' && shape?.nodeName === 'p:sp') {
      const attrs = shape.getElementsByTagName('p:cNvSpPr')[0]
      if (attrs) {
        attrs.setAttribute('txBox', '1')
        changed = true
      }
    }
    if (el.type === 'shape' && el.text && !el.special && !el.pattern && !el.flipH && !el.flipV && shape?.nodeName === 'p:sp') {
      const label = objects.get('xslide:text:' + el.id)
      const body = label && direct(label, 'txBody')
      if (body && label && !direct(shape, 'txBody') && shape.nextSibling === label) {
        shape.appendChild(body)
        tree.removeChild(label)
        changed = true
      }
    }
    if (el.groupId) {
      const group = members.get(el.groupId) || []
      group.push(el.id)
      members.set(el.groupId, group)
    }
  }

  // Group only contiguous, single-object members. Identity child coordinates
  // keep their original positions and sizes even after ungrouping in Office.
  const separate = new Set((slide.animationTimeline?.animations.length ? slide.animationTimeline.animations : slide.animations || [])
    .map(item => item.target?.elementId || ('elId' in item ? item.elId : undefined)))
  const shapes = children(tree)
  const positions = new Map(shapes.map((shape, i) => [shape, i]))
  for (const [groupId, memberIds] of members) {
    if (memberIds.length < 2 || memberIds.some(id => separate.has(id))) continue
    const nodes = memberIds.map(id => objects.get(xslidePptxObjectName(id))).filter((node): node is Element => !!node)
    if (nodes.length !== memberIds.length || nodes.some((node, i) =>
      node.nodeName !== 'p:sp' || positions.get(node) !== positions.get(nodes[0])! + i ||
      objects.get('xslide:text:' + memberIds[i])?.parentNode === tree || objects.has('xslide:pattern:' + memberIds[i]))) continue
    const boxes = nodes.map(node => {
      const transform = node.getElementsByTagName('a:xfrm')[0]
      if (!transform || Number(transform.getAttribute('rot'))) return
      const off = direct(transform, 'off')
      const extent = direct(transform, 'ext')
      if (!off || !extent) return
      return { x: Number(off.getAttribute('x')), y: Number(off.getAttribute('y')), w: Number(extent.getAttribute('cx')), h: Number(extent.getAttribute('cy')) }
    }).filter(box => box && box.w > 0 && box.h > 0)
    if (boxes.length !== nodes.length) continue
    const x = Math.min(...boxes.map(box => box!.x))
    const y = Math.min(...boxes.map(box => box!.y))
    const cx = Math.max(...boxes.map(box => box!.x + box!.w)) - x
    const cy = Math.max(...boxes.map(box => box!.y + box!.h)) - y
    if (![x, y, cx, cy].every(Number.isSafeInteger)) continue
    const append = (parent: Element, name: string, attrs: Record<string, string | number> = {}) => {
      const element = doc.createElementNS(doc.documentElement.lookupNamespaceURI(name[0]), name)
      for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, String(value))
      return parent.appendChild(element)
    }
    const group = doc.createElementNS(tree.namespaceURI, 'p:grpSp')
    tree.insertBefore(group, nodes[0])
    const props = append(group, 'p:nvGrpSpPr')
    const id = String(++nextId)
    append(props, 'p:cNvPr', { id, name: 'XSlide ' + groupId })
    append(props, 'p:cNvGrpSpPr')
    append(props, 'p:nvPr')
    const transform = append(append(group, 'p:grpSpPr'), 'a:xfrm')
    append(transform, 'a:off', { x, y })
    append(transform, 'a:ext', { cx, cy })
    append(transform, 'a:chOff', { x, y })
    append(transform, 'a:chExt', { cx, cy })
    for (const node of nodes) group.appendChild(node)
    groups.set(groupId, id)
    changed = true
  }
  return { xml: changed ? new XMLSerializer().serializeToString(doc) : xml, ids, groups }
}

const ensureAnimationNamespaces = (xml: string) => xml.replace(/<p:sld\b([^>]*)>/, (match, attributes: string) => {
  const prefixes: string[] = []
  let nextAttributes = attributes
  if (/\bp14:/.test(xml)) {
    prefixes.push('p14')
    if (!/xmlns:p14=/.test(nextAttributes)) {
      nextAttributes += ' xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"'
    }
  }
  if (/\bp159:/.test(xml)) {
    prefixes.push('p159')
    if (!/xmlns:p159=/.test(nextAttributes)) {
      nextAttributes += ' xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main"'
    }
  }
  if (!prefixes.length) return match
  if (!/xmlns:mc=/.test(nextAttributes)) {
    nextAttributes += ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"'
  }
  const ignorable = /mc:Ignorable="([^"]*)"/.exec(nextAttributes)
  if (ignorable) {
    const values = new Set(ignorable[1].split(/\s+/).filter(Boolean))
    prefixes.forEach(prefix => values.add(prefix))
    nextAttributes = nextAttributes.replace(ignorable[0], `mc:Ignorable="${Array.from(values).join(' ')}"`)
  }
  else nextAttributes += ` mc:Ignorable="${prefixes.join(' ')}"`
  return `<p:sld${nextAttributes}>`
})

const injectSlideMetadata = (xml: string, slide: Slide) => {
  const prepared = prepareNativeObjects(xml, slide)
  const { ids, groups } = prepared
  xml = prepared.xml
  const effect = slide.transition || (slide.turningMode || slide.animations?.length || slide.animationTimeline?.animations.length
    ? editorTurningModeTransition(slide.turningMode) : undefined)
  const transition = effect?.type === 'none' && effect.autoAdvanceAfter === undefined ? '' : writePptxTransition(effect)
  const timeline = resolvePptxExportTimeline(slide, ids, groups)
  const timing = writePptxTiming(timeline, ids, groups)
  if (!transition && !timing) return xml

  const withoutOldMetadata = xml
    .replace(/<p:transition\b[^>]*\/>|<p:transition\b[\s\S]*?<\/p:transition>/g, '')
    .replace(/<p:timing\b[^>]*\/>|<p:timing\b[\s\S]*?<\/p:timing>/g, '')
  const metadata = transition + timing
  const rootExtensionIndex = withoutOldMetadata.lastIndexOf('<p:extLst')
  const slideEndIndex = withoutOldMetadata.lastIndexOf('</p:sld>')
  const insertionIndex = rootExtensionIndex > withoutOldMetadata.lastIndexOf('</p:cSld>')
    ? rootExtensionIndex
    : slideEndIndex
  if (insertionIndex < 0) return xml
  return ensureAnimationNamespaces(
    `${withoutOldMetadata.slice(0, insertionIndex)}${metadata}${withoutOldMetadata.slice(insertionIndex)}`,
  )
}

export const postProcessPptxExport = async (
  content: ArrayBuffer | Blob | Uint8Array,
  presentation: PresentationContent,
) => {
  const zip = await JSZip.loadAsync(content)
  await Promise.all(presentation.slides.map(async (slide, index) => {
    if (!slide.animationTimeline?.animations.length && !slide.animations?.length &&
        !slide.transition && (!slide.turningMode || slide.turningMode === 'no') &&
        !slide.elements.some(el => el.type === 'text' || el.groupId || (el.type === 'shape' && el.text))) return
    const path = `ppt/slides/slide${index + 1}.xml`
    const file = zip.file(path)
    if (!file) return
    const xml = await file.async('string')
    zip.file(path, injectSlideMetadata(xml, slide))
  }))
  await embedXSlidePresentationDocument(zip, presentation)
  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    compression: 'DEFLATE',
  })
}
