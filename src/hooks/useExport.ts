import { createVNode, render, computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { saveAs } from 'file-saver'
import pptxgen from 'pptxgenjs'
import tinycolor from 'tinycolor2'
import { analyzePresentationResources, getChartOption } from 'xslide-presentation-player'
import { presentationTableRowHeight } from '@xslide/presentation-core'
import { toPng, toJpeg } from 'html-to-image'
import { useSlidesStore } from '@/store'
import { CLIPPATHS, ClipPathTypes } from '@/configs/imageClip'
import type { PPTElementOutline, PPTElementShadow, PPTElementLink, Slide, TextInset } from '@/types/slides'
import { getElementRange, getLineElementPath, getTableSubThemeColor } from '@/utils/element'
import { type AST, toAST } from '@/utils/htmlParser'
import { type SvgPoints, toPoints } from '@/utils/svgPathParser'
import { xslideFile } from '@/utils/xslideFile'
import { svg2Base64 } from '@/utils/svg2Base64'
import { ExportImageDownloadError, preloadExportImages } from '@/utils/exportImage'
import message from '@/utils/message'
import { serializePresentation } from '@/utils/presentation'
import { exportPptxTextMargin, postProcessPptxExport, xslidePptxObjectName, renderPptxChartImage } from '@/utils/pptxExport'
import { parseTableText, serializeTableText } from '@/utils/prosemirror/table'
import { getHiddenTableCells, getTableDisplayData } from '@/utils/table'

import BaseLatexElement from '@/views/components/element/LatexElement/BaseLatexElement.vue'
import BaseShapeElement from '@/views/components/element/ShapeElement/BaseShapeElement.vue'

// Wait for the preview DOM and fonts, then restore any temporary SVG changes.
const captureSlide = async (node: HTMLElement, format: string, quality: number, ignoreWebfont = false) => {
  const spans = [...node.querySelectorAll('foreignObject [xmlns]')].map(span => [span, span.getAttribute('xmlns')!] as const)
  try {
    for (const [span] of spans) span.removeAttribute('xmlns')
    const capture = format === 'png' ? toPng : toJpeg
    return await capture(node, { quality, width: 1600, fontEmbedCSS: ignoreWebfont ? '' : undefined })
  }
  finally {
    for (const [span, value] of spans) span.setAttribute('xmlns', value)
  }
}

export default () => {
  const slidesStore = useSlidesStore()
  const { theme, viewportRatio, title, viewportSize } = storeToRefs(slidesStore)

  const defaultFontSize = 16

  // The importer converts native points to CSS pixels at 96 dpi.
  const ratioPx2Inch = computed(() => {
    const imported = slidesStore.originalPptx?.baseline.width === viewportSize.value ||
      slidesStore.slides.some(slide => slide.elements.some(el => el.source?.provider === 'pptx'))
    return imported && viewportSize.value >= 96 && viewportSize.value <= 5376 ? 96 : viewportSize.value / 10
  })
  const ratioPx2Pt = computed(() => ratioPx2Inch.value / 72)

  const exporting = ref(false)

  const setPPTXLayout = (pptx: pptxgen) => {
    pptx.author = 'XSlide'
    pptx.company = 'XSlide'
    pptx.title = title.value
    const layoutName = 'XSLIDE_CUSTOM_LAYOUT'
    pptx.defineLayout({
      name: layoutName,
      width: viewportSize.value / ratioPx2Inch.value,
      height: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
    })
    pptx.layout = layoutName
  }

  const exportImage = async (domRef: HTMLElement, format: string, quality: number, ignoreWebfont = true) => {
    if (exporting.value) return
    exporting.value = true
    try {
      await document.fonts.ready
      saveAs(await captureSlide(domRef, format, quality, ignoreWebfont), `${title.value}.${format}`)
    }
    catch {
      message.error('导出图片失败')
    }
    finally {
      exporting.value = false
    }
  }

  const exportImagePPTX = async (domRefs: NodeListOf<Element>, _slides: Slide[]) => {
    if (exporting.value) return
    if (!_slides.length || domRefs.length !== _slides.length) {
      message.error('请确认要导出的幻灯片已加载')
      return
    }
    exporting.value = true
    try {
      await document.fonts.ready
      const pptx = new pptxgen()
      setPPTXLayout(pptx)
      // Bound decoded canvases to two pages, preserving the requested order.
      for (let i = 0; i < domRefs.length; i += 2) {
        const batch = [domRefs[i], domRefs[i + 1]].filter(Boolean)
        const images = await Promise.all(batch.map(node => captureSlide(node as HTMLElement, 'jpeg', 1)))
        for (const [offset, data] of images.entries()) {
          const slide = pptx.addSlide()
          if (_slides[i + offset].hidden) slide.hidden = true
          slide.addImage({
            data, x: 0, y: 0,
            w: viewportSize.value / ratioPx2Inch.value,
            h: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
          })
        }
      }
      await pptx.writeFile({ fileName: `${title.value}.pptx` })
    }
    catch {
      message.error('导出失败')
    }
    finally {
      exporting.value = false
    }
  }

  const exportXSlide = (selection: Slide[]) => {
    const document = serializePresentation(selection)
    saveAs(xslideFile(document), `${document.title}.xslide`)
  }
  
  // 导出JSON文件
  const exportJSON = () => {
    const json = serializePresentation()
    const resources = analyzePresentationResources(json)
    if (!resources.portable) {
      const blocking = resources.issues.filter(issue => issue.severity === 'blocking')
      message.error(`JSON 中有 ${blocking.length} 个不可移植资源，请先上传媒体或改为绝对链接`)
      return
    }
    const blob = new Blob([JSON.stringify(json)], { type: 'application/json;charset=utf-8' })
    saveAs(blob, `${title.value}.json`)
  }

  // 格式化颜色值为 透明度 + HexString，供pptxgenjs使用
  const formatColor = (_color: string) => {
    if (!_color) {
      return {
        alpha: 0,
        color: '#000000',
      }
    }

    const c = tinycolor(_color)
    const alpha = c.getAlpha()
    const color = alpha === 0 ? '#ffffff' : c.setAlpha(1).toHexString()
    return {
      alpha,
      color,
    }
  }

  type FormatColor = ReturnType<typeof formatColor>

  const formatFontFace = (family: string) => {
    const quoted = family.trim().match(/^"((?:\\.|[^"\\])*)"|^'((?:\\.|[^'\\])*)'/)
    const name = quoted ? (quoted[1] ?? quoted[2]).replace(/\\(["'\\])/g, '$1') : family.split(',')[0].trim()
    return name.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }

  // 将HTML字符串格式化为pptxgenjs所需的格式
  // 核心思路：将HTML字符串按样式分片平铺，每个片段需要继承祖先元素的样式信息，遇到块级元素需要换行
  const formatHTML = (html: string) => {
    const ast = toAST(html)
    let bulletFlag = false
    let indent = 0

    const slices: pptxgen.TextProps[] = []
    const parse = (obj: AST[], baseStyleObj: Record<string, string> = {}) => {

      for (const item of obj) {
        const isBlockTag = 'tagName' in item && ['div', 'li', 'p'].includes(item.tagName)

        if (isBlockTag && slices.length) {
          const lastSlice = slices[slices.length - 1]
          if (!lastSlice.options) lastSlice.options = {}
          lastSlice.options.breakLine = true
        }

        const styleObj = { ...baseStyleObj }
        const styleAttr = 'attributes' in item ? item.attributes.find(attr => attr.key === 'style') : null
        if (styleAttr && styleAttr.value) {
          let hasGradient = false
          const styleArr = styleAttr.value.split(';')
          for (const styleItem of styleArr) {
            const match = styleItem.match(/([^:]+):\s*(.+)/)
            if (match) {
              const [key, value] = [match[1].trim(), match[2].trim()]
              if (key && value) {
                if (key === 'background' && value.includes('linear-gradient')) {
                  hasGradient = true
                  const colorMatches = value.match(/#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}|rgba?\([^)]+\)/g)
                  if (colorMatches && colorMatches.length > 0) {
                    const colors = colorMatches.map(c => tinycolor(c))
                    const avgColor = colors.reduce((acc, c) => {
                      const rgb = c.toRgb()
                      return {
                        r: acc.r + rgb.r / colors.length,
                        g: acc.g + rgb.g / colors.length,
                        b: acc.b + rgb.b / colors.length,
                      }
                    }, { r: 0, g: 0, b: 0 })
                    styleObj['color'] = tinycolor(avgColor).toHexString()
                  }
                }
                else if (hasGradient && (key === 'background-clip' || key === '-webkit-background-clip' || (key === 'color' && value === 'transparent'))) {
                  continue
                }
                else if (key === 'font-family') {
                  const template = document.createElement('template')
                  template.innerHTML = `<span style="${styleAttr.value.replace(/"/g, '&quot;')}"></span>`
                  const family = (template.content.firstElementChild as HTMLElement).style.fontFamily
                  if (family) styleObj[key] = family
                }
                else styleObj[key] = value
              }
            }
          }
        }

        if ('tagName' in item) {
          if (item.tagName === 'em') {
            styleObj['font-style'] = 'italic'
          }
          if (item.tagName === 'strong') {
            styleObj['font-weight'] = 'bold'
          }
          if (item.tagName === 'sup') {
            styleObj['vertical-align'] = 'super'
          }
          if (item.tagName === 'sub') {
            styleObj['vertical-align'] = 'sub'
          }
          if (item.tagName === 'a') {
            const attr = item.attributes.find(attr => attr.key === 'href')
            styleObj['href'] = attr?.value || ''
          }
          if (item.tagName === 'ul') {
            styleObj['list-type'] = 'ul'
          }
          if (item.tagName === 'ol') {
            styleObj['list-type'] = 'ol'
          }
          if (item.tagName === 'li') {
            bulletFlag = true
          }
          if (item.tagName === 'p') {
            if ('attributes' in item) {
              const dataIndentAttr = item.attributes.find(attr => attr.key === 'data-indent')
              if (dataIndentAttr && dataIndentAttr.value) indent = +dataIndentAttr.value
            }
          }
        }

        if ('tagName' in item && item.tagName === 'br') {
          slices.push({ text: '', options: { breakLine: true } })
        }
        else if ('content' in item) {
          const text = item.content.replace(/&nbsp;/g, ' ').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\n/g, '')
          const options: pptxgen.TextPropsOptions = {}

          if (styleObj['font-size']) {
            options.fontSize = parseFloat(styleObj['font-size']) / ratioPx2Pt.value
          }
          if (styleObj['color']) {
            options.color = formatColor(styleObj['color']).color
          }
          if (styleObj['background-color']) {
            options.highlight = formatColor(styleObj['background-color']).color
          }
          if (styleObj['text-decoration-line']) {
            if (styleObj['text-decoration-line'].indexOf('underline') !== -1) {
              options.underline = {
                color: options.color || '#000000',
                style: 'sng',
              }
            }
            if (styleObj['text-decoration-line'].indexOf('line-through') !== -1) {
              options.strike = 'sngStrike'
            }
          }
          if (styleObj['text-decoration']) {
            if (styleObj['text-decoration'].indexOf('underline') !== -1) {
              options.underline = {
                color: options.color || '#000000',
                style: 'sng',
              }
            }
            if (styleObj['text-decoration'].indexOf('line-through') !== -1) {
              options.strike = 'sngStrike'
            }
          }
          if (styleObj['vertical-align']) {
            if (styleObj['vertical-align'] === 'super') options.superscript = true
            if (styleObj['vertical-align'] === 'sub') options.subscript = true
          }
          if (styleObj['text-align']) options.align = styleObj['text-align'] as pptxgen.HAlign
          if (styleObj['font-weight']) options.bold = styleObj['font-weight'] === 'bold'
          if (styleObj['font-style']) options.italic = styleObj['font-style'] === 'italic'
          if (styleObj['font-family']) options.fontFace = formatFontFace(styleObj['font-family'])
          if (styleObj['href']) options.hyperlink = { url: styleObj['href'] }

          if (bulletFlag && styleObj['list-type'] === 'ol') {
            options.bullet = { type: 'number', indent: (options.fontSize || defaultFontSize) * 1.25 }
            options.paraSpaceBefore = 0.1
            bulletFlag = false
          }
          if (bulletFlag && styleObj['list-type'] === 'ul') {
            options.bullet = { indent: (options.fontSize || defaultFontSize) * 1.25 }
            options.paraSpaceBefore = 0.1
            bulletFlag = false
          }
          if (indent) {
            options.indentLevel = indent
            indent = 0
          }

          slices.push({ text, options })
        }
        else if ('children' in item) parse(item.children, styleObj)
      }
    }
    parse(ast)
    return slices
  }

  type Points = Array<
    | { x: number; y: number; moveTo?: boolean }
    | { x: number; y: number; curve: { type: 'arc'; hR: number; wR: number; stAng: number; swAng: number } }
    | { x: number; y: number; curve: { type: 'quadratic'; x1: number; y1: number } }
    | { x: number; y: number; curve: { type: 'cubic'; x1: number; y1: number; x2: number; y2: number } }
    | { close: true }
  >

  // 将SVG路径信息格式化为pptxgenjs所需要的格式
  const formatPoints = (points: SvgPoints, scale = { x: 1, y: 1 }): Points => {
    return points.map(point => {
      if (point.close !== undefined) {
        return { close: true }
      }
      else if (point.type === 'M') {
        return {
          x: point.x / ratioPx2Inch.value * scale.x,
          y: point.y / ratioPx2Inch.value * scale.y,
          moveTo: true,
        }
      }
      else if (point.curve) {
        if (point.curve.type === 'cubic') {
          return {
            x: point.x / ratioPx2Inch.value * scale.x,
            y: point.y / ratioPx2Inch.value * scale.y,
            curve: {
              type: 'cubic',
              x1: (point.curve.x1 as number) / ratioPx2Inch.value * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch.value * scale.y,
              x2: (point.curve.x2 as number) / ratioPx2Inch.value * scale.x,
              y2: (point.curve.y2 as number) / ratioPx2Inch.value * scale.y,
            },
          }
        }
        else if (point.curve.type === 'quadratic') {
          return {
            x: point.x / ratioPx2Inch.value * scale.x,
            y: point.y / ratioPx2Inch.value * scale.y,
            curve: {
              type: 'quadratic',
              x1: (point.curve.x1 as number) / ratioPx2Inch.value * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch.value * scale.y,
            },
          }
        }
      }
      return {
        x: point.x / ratioPx2Inch.value * scale.x,
        y: point.y / ratioPx2Inch.value * scale.y,
      }
    })
  }

  // 获取阴影配置
  const getShadowOption = (shadow: PPTElementShadow): pptxgen.ShadowProps => {
    const c = formatColor(shadow.color)
    const { h, v } = shadow

    let offset = 4
    let angle = 45

    if (h === 0 && v === 0) {
      offset = 4
      angle = 45
    }
    else if (h === 0) {
      if (v > 0) {
        offset = v
        angle = 90
      }
      else {
        offset = -v
        angle = 270
      }
    }
    else if (v === 0) {
      if (h > 0) {
        offset = h
        angle = 1
      }
      else {
        offset = -h
        angle = 180
      }
    }
    else if (h > 0 && v > 0) {
      offset = Math.max(h, v)
      angle = 45
    }
    else if (h > 0 && v < 0) {
      offset = Math.max(h, -v)
      angle = 315
    }
    else if (h < 0 && v > 0) {
      offset = Math.max(-h, v)
      angle = 135
    }
    else if (h < 0 && v < 0) {
      offset = Math.max(-h, -v)
      angle = 225
    }

    return {
      type: 'outer',
      color: c.color.replace('#', ''),
      opacity: c.alpha,
      blur: shadow.blur / ratioPx2Pt.value,
      offset,
      angle,
    }
  }

  const dashTypeMap = {
    'solid': 'solid',
    'dashed': 'dash',
    'dotted': 'sysDot',
  }

  // 获取边框配置
  const getOutlineOption = (outline: PPTElementOutline): pptxgen.ShapeLineProps => {
    const c = formatColor(outline?.color || '#000000')
    
    return {
      color: c.color, 
      transparency: (1 - c.alpha) * 100,
      width: (outline.width || 1) / ratioPx2Pt.value, 
      dashType: outline.style ? dashTypeMap[outline.style] as 'solid' | 'dash' | 'sysDot' : 'solid',
    }
  }

  // 判断是否为SVG图片地址
  const isSVGImage = (url: string) => /^data:image\/svg\+xml(?:;[^,]*)?,/i.test(url)

  const collectExportImageSources = (_slides: Slide[], ignoreMedia: boolean) => {
    const sources: string[] = []
    for (const slide of _slides) {
      if (slide.background?.type === 'image' && slide.background.image?.src) {
        sources.push(slide.background.image.src)
      }
      for (const element of slide.elements || []) {
        if (element.type === 'image') sources.push(element.src)
        else if (element.type === 'shape' && element.pattern) sources.push(element.pattern)
        else if (!ignoreMedia && element.type === 'video' && element.poster) sources.push(element.poster)
        else if (element.type === 'widget' && element.poster) sources.push(element.poster)
      }
    }
    return sources
  }

  const exportImageErrorMessage = (error: unknown) => {
    if (!(error instanceof ExportImageDownloadError)) return '导出失败'
    try {
      const url = new URL(error.source, window.location.href)
      return `图片下载失败：${url.host}${url.pathname}`
    }
    catch {
      return `图片下载失败：${error.source.slice(0, 100)}`
    }
  }

  // 导出PPTX文件
  const buildPPTX = async (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean) => {
    const embeddedPresentation = serializePresentation(_slides)
    _slides = embeddedPresentation.slides
    // Exporting a single slide or a range changes the page numbers of internal links.
    const pageNumbers = new Map(_slides.map((slide, index) => [slide.id, index + 1]))
    const getLinkOption = (link: PPTElementLink): pptxgen.HyperlinkProps | null => {
      if (link.type === 'web') return { url: link.target }
      const page = pageNumbers.get(link.target)
      return page ? { slide: page } : null
    }
    const exportImages = await preloadExportImages(collectExportImageSources(_slides, ignoreMedia))
    const getExportImage = (source: string) => exportImages.get(source) || source
    const pptx = new pptxgen()
    setPPTXLayout(pptx)

    if (masterOverwrite) {
      const { color: bgColor, alpha: bgAlpha } = formatColor(theme.value.backgroundColor)
      pptx.defineSlideMaster({
        title: 'XSLIDE_MASTER',
        background: { color: bgColor, transparency: (1 - bgAlpha) * 100 },
      })
    }

    for (const slide of _slides) {
      const pptxSlide = pptx.addSlide()
      if (slide.hidden) pptxSlide.hidden = true

      if (slide.background) {
        const background = slide.background
        if (background.type === 'image' && background.image) {
          const data = getExportImage(background.image.src)
          if (isSVGImage(data)) {
            pptxSlide.addImage({
              data,
              x: 0,
              y: 0,
              w: viewportSize.value / ratioPx2Inch.value,
              h: viewportSize.value * viewportRatio.value / ratioPx2Inch.value,
            })
          }
          else pptxSlide.background = { data }
        }
        else if (background.type === 'solid' && background.color) {
          const c = formatColor(background.color)
          pptxSlide.background = { color: c.color, transparency: (1 - c.alpha) * 100 }
        }
        else if (background.type === 'gradient' && background.gradient) {
          const colors = background.gradient.colors
          const color1 = colors[0].color
          const color2 = colors[colors.length - 1].color
          const color = tinycolor.mix(color1, color2).toHexString()
          const c = formatColor(color)
          pptxSlide.background = { color: c.color, transparency: (1 - c.alpha) * 100 }
        }
      }
      if (slide.remark) {
        const doc = new DOMParser().parseFromString(slide.remark, 'text/html')
        const pList = doc.body.querySelectorAll('p')
        const text = []
        for (const p of pList) {
          const textContent = p.textContent
          text.push(textContent || '')
        }
        pptxSlide.addNotes(text.join('\n'))
      }

      if (!slide.elements) continue

      for (const el of slide.elements) {
        if (el.type === 'text') {
          const textProps = formatHTML(el.content)
          const inset = el.inset || [10, 10, 10, 10]

          const options: pptxgen.TextPropsOptions = {
            objectName: xslidePptxObjectName(el.id),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            fontSize: defaultFontSize / ratioPx2Pt.value,
            fontFace: '微软雅黑',
            color: '#000000',
            valign: el.vAlign || 'top',
            margin: exportPptxTextMargin(inset, ratioPx2Pt.value),
            paraSpaceBefore: 5 / ratioPx2Pt.value,
            lineSpacingMultiple: 1.5 / 1.15,
          }
          if (el.rotate) options.rotate = el.rotate
          if (el.wordSpace) options.charSpacing = el.wordSpace / ratioPx2Pt.value
          if (el.lineHeight) options.lineSpacingMultiple = el.lineHeight / 1.15
          if (el.fill) {
            const c = formatColor(el.fill)
            const opacity = el.opacity === undefined ? 1 : el.opacity
            options.fill = { color: c.color, transparency: (1 - c.alpha * opacity) * 100 }
          }
          if (el.defaultColor) options.color = formatColor(el.defaultColor).color
          if (el.defaultFontName) options.fontFace = el.defaultFontName
          if (el.shadow) options.shadow = getShadowOption(el.shadow)
          if (el.outline?.width) options.line = getOutlineOption(el.outline)
          if (el.opacity !== undefined) options.transparency = (1 - el.opacity) * 100
          if (el.paragraphSpace !== undefined) options.paraSpaceBefore = el.paragraphSpace / ratioPx2Pt.value
          if (el.vertical) options.vert = 'eaVert'
          if (!el.fixedHeight) options.fit = 'resize'
          if (el.link) options.hyperlink = getLinkOption(el.link) || undefined

          pptxSlide.addText(textProps, options)
        }

        else if (el.type === 'image') {
          const options: pptxgen.ImageProps = {
            objectName: xslidePptxObjectName(el.id),
            data: getExportImage(el.src),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
          }

          if (el.flipH) options.flipH = el.flipH
          if (el.flipV) options.flipV = el.flipV
          if (el.rotate) options.rotate = el.rotate
          if (el.link) {
            const linkOption = getLinkOption(el.link)
            if (linkOption) options.hyperlink = linkOption
          }
          if (el.filters?.opacity) options.transparency = 100 - parseInt(el.filters?.opacity)
          if (el.clip) {
            if (el.clip.shape === 'ellipse') options.rounding = true

            const [start, end] = el.clip.range
            const [startX, startY] = start
            const [endX, endY] = end

            const originW = el.width / ((endX - startX) / ratioPx2Inch.value)
            const originH = el.height / ((endY - startY) / ratioPx2Inch.value)

            options.w = originW / ratioPx2Inch.value
            options.h = originH / ratioPx2Inch.value

            options.sizing = {
              type: 'crop',
              x: startX / ratioPx2Inch.value * originW / ratioPx2Inch.value,
              y: startY / ratioPx2Inch.value * originH / ratioPx2Inch.value,
              w: (endX - startX) / ratioPx2Inch.value * originW / ratioPx2Inch.value,
              h: (endY - startY) / ratioPx2Inch.value * originH / ratioPx2Inch.value,
            }
          }

          pptxSlide.addImage(options)

          if (el.outline && (el.outline.width || 0) > 0) {
            // 描边使用裁切后的元素外框，不能复用裁切时放大的图片尺寸。
            const outlineOptions: pptxgen.ShapeProps = {
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
              fill: { color: 'FFFFFF', transparency: 100 },
              line: getOutlineOption(el.outline),
              rotate: el.rotate,
              flipH: el.flipH,
              flipV: el.flipV,
            }
            const clipShape = CLIPPATHS[el.clip?.shape || ClipPathTypes.RECT] || CLIPPATHS.rect
            let outlineType = pptx.ShapeType.rect

            if (clipShape.type === ClipPathTypes.ELLIPSE) outlineType = pptx.ShapeType.ellipse
            else if (clipShape.type === ClipPathTypes.POLYGON && clipShape.createPath) {
              outlineType = 'custGeom' as pptxgen.ShapeType
              outlineOptions.points = formatPoints(toPoints(clipShape.createPath(el.width, el.height)))
            }
            else if (clipShape.type === ClipPathTypes.RECT) {
              const radius = Math.max(0, el.radius || parseFloat(clipShape.radius || '0'))
              if (radius) {
                // SVG 的 rx/ry 分别受宽高的一半约束，保留非正方形图片的圆角边界。
                const rx = Math.min(radius, el.width / 2)
                const ry = Math.min(radius, el.height / 2)
                const { width: w, height: h } = el
                const path = `M ${rx} 0 L ${w - rx} 0 A ${rx} ${ry} 0 0 1 ${w} ${ry}
                  L ${w} ${h - ry} A ${rx} ${ry} 0 0 1 ${w - rx} ${h}
                  L ${rx} ${h} A ${rx} ${ry} 0 0 1 0 ${h - ry}
                  L 0 ${ry} A ${rx} ${ry} 0 0 1 ${rx} 0 Z`
                outlineType = 'custGeom' as pptxgen.ShapeType
                outlineOptions.points = formatPoints(toPoints(path))
              }
            }

            if (outlineOptions.points) outlineOptions.points.push({ close: true })
            pptxSlide.addShape(outlineType, outlineOptions)
          }
        }

        else if (el.type === 'shape') {
          if (el.special) {
            const container = document.createElement('div')
            const vm = createVNode(BaseShapeElement, { elementInfo: el }, null)
            render(vm, container)
            const svgRef = container.querySelector('svg')
            const base64SVG = svgRef ? svg2Base64(svgRef) : ''
            render(null, container)

            if (!base64SVG) continue

            const options: pptxgen.ImageProps = {
              objectName: xslidePptxObjectName(el.id),
              data: base64SVG,
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
            }
            if (el.rotate) options.rotate = el.rotate
            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }

            pptxSlide.addImage(options)
          }
          else {
            const scale = {
              x: el.width / el.viewBox[0],
              y: el.height / el.viewBox[1],
            }
            const points = formatPoints(toPoints(el.path), scale)
  
            let fillColor = formatColor(el.fill)
            if (el.gradient) {
              const colors = el.gradient.colors
              const color1 = colors[0].color
              const color2 = colors[colors.length - 1].color
              const color = tinycolor.mix(color1, color2).toHexString()
              fillColor = formatColor(color)
            }
            if (el.pattern) fillColor = formatColor('#00000000')
            const opacity = el.opacity === undefined ? 1 : el.opacity
  
            const options: pptxgen.ShapeProps = {
              objectName: xslidePptxObjectName(el.id),
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
              fill: { color: fillColor.color, transparency: (1 - fillColor.alpha * opacity) * 100 },
              points,
            }
            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.shadow) options.shadow = getShadowOption(el.shadow)
            if (el.outline?.width) options.line = getOutlineOption(el.outline)
            if (el.rotate) options.rotate = el.rotate
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }

            // Keep common shapes as editable Office presets when their
            // unmodified path exactly matches the normalized outline.
            const [w, h] = el.viewBox
            const rectangle = el.path === `M 0 0 L ${w} 0 L ${w} ${h} L 0 ${h} Z`
            const diamond = el.path === `M ${w / 2} 0 L 0 ${h / 2} L ${w / 2} ${h} L ${w} ${h / 2} Z`
            const preset = rectangle ? 'rect' : diamond ? 'diamond' : 'custGeom'
            pptxSlide.addShape(preset as pptxgen.ShapeType, options)
          }
          if (el.text) {
            const textProps = formatHTML(el.text.content)
            const inset = el.text.inset || [10, 10, 10, 10]

            const options: pptxgen.TextPropsOptions = {
              objectName: `xslide:text:${el.id}`,
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
              fontSize: defaultFontSize / ratioPx2Pt.value,
              fontFace: '微软雅黑',
              color: '#000000',
              paraSpaceBefore: 5 / ratioPx2Pt.value,
              margin: exportPptxTextMargin(inset, ratioPx2Pt.value),
              valign: el.text.align,
            }
            if (el.rotate) options.rotate = el.rotate
            if (el.text.defaultColor) options.color = formatColor(el.text.defaultColor).color
            if (el.text.defaultFontName) options.fontFace = el.text.defaultFontName
            if (el.link) options.hyperlink = getLinkOption(el.link) || undefined

            pptxSlide.addText(textProps, options)
          }
          if (el.pattern) {
            const options: pptxgen.ImageProps = {
              objectName: `xslide:pattern:${el.id}`,
              data: getExportImage(el.pattern),
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
            }
  
            if (el.flipH) options.flipH = el.flipH
            if (el.flipV) options.flipV = el.flipV
            if (el.rotate) options.rotate = el.rotate
            if (el.link) {
              const linkOption = getLinkOption(el.link)
              if (linkOption) options.hyperlink = linkOption
            }

            pptxSlide.addImage(options)
          }
        }

        else if (el.type === 'line') {
          const path = getLineElementPath(el)
          const points = formatPoints(toPoints(path))
          const { minX, maxX, minY, maxY } = getElementRange(el)
          const c = formatColor(el.color)

          const options: pptxgen.ShapeProps = {
            objectName: xslidePptxObjectName(el.id),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: (maxX - minX) / ratioPx2Inch.value,
            h: (maxY - minY) / ratioPx2Inch.value,
            line: {
              color: c.color, 
              transparency: (1 - c.alpha) * 100,
              width: el.width / ratioPx2Pt.value, 
              dashType: dashTypeMap[el.style] as 'solid' | 'dash' | 'sysDot',
              beginArrowType: el.points[0] ? 'arrow' : 'none',
              endArrowType: el.points[1] ? 'arrow' : 'none',
            },
            points,
          }
          if (el.shadow) options.shadow = getShadowOption(el.shadow)
          if (el.link) {
            const linkOption = getLinkOption(el.link)
            if (linkOption) options.hyperlink = linkOption
          }

          const straight = !el.broken && !el.broken2 && !el.curve && !el.cubic &&
            Math.min(el.start[0], el.end[0]) === 0 && Math.min(el.start[1], el.end[1]) === 0
          if (straight) {
            options.flipH = el.start[0] > el.end[0]
            options.flipV = el.start[1] > el.end[1]
          }
          pptxSlide.addShape((straight ? 'line' : 'custGeom') as pptxgen.ShapeType, options)
        }

        else if (el.type === 'chart') {
          if (el.chartType === 'funnel') {
            const option = getChartOption({
              type: el.chartType, data: el.data, themeColors: el.themeColors,
              textColor: el.textColor, lineColor: el.lineColor,
            })
            if (!option) throw new Error('无法生成漏斗图')
            pptxSlide.addImage({
              objectName: xslidePptxObjectName(el.id),
              data: renderPptxChartImage(el, option),
              altText: el.name || '漏斗图',
              x: el.left / ratioPx2Inch.value,
              y: el.top / ratioPx2Inch.value,
              w: el.width / ratioPx2Inch.value,
              h: el.height / ratioPx2Inch.value,
              rotate: el.rotate,
              hyperlink: el.link ? getLinkOption(el.link) || undefined : undefined,
            })
            continue
          }
          const chartData = []
          for (let i = 0; i < el.data.series.length; i++) {
            const item = el.data.series[i]
            chartData.push({
              name: `系列${i + 1}`,
              labels: el.data.labels,
              values: item,
            })
          }

          let chartColors: string[] = []
          if (el.themeColors.length === 10) chartColors = el.themeColors.map(color => formatColor(color).color)
          else if (el.themeColors.length === 1) chartColors = tinycolor(el.themeColors[0]).analogous(10).map(color => formatColor(color.toHexString()).color)
          else {
            const len = el.themeColors.length
            const supplement = tinycolor(el.themeColors[len - 1]).analogous(10 + 1 - len).map(color => color.toHexString())
            chartColors = [...el.themeColors.slice(0, len - 1), ...supplement].map(color => formatColor(color).color)
          }
          
          const options: pptxgen.IChartOpts = {
            objectName: xslidePptxObjectName(el.id),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            chartColors: (el.chartType === 'pie' || el.chartType === 'ring') ? chartColors : chartColors.slice(0, el.data.series.length),
          }

          const textColor = formatColor(el.textColor || '#000000').color
          options.catAxisLabelColor = textColor
          options.valAxisLabelColor = textColor

          const fontSize = 14 / ratioPx2Pt.value
          options.catAxisLabelFontSize = fontSize
          options.valAxisLabelFontSize = fontSize
          
          if (el.fill || el.outline) {
            const plotArea: pptxgen.IChartPropsFillLine = {}
            if (el.fill) {
              plotArea.fill = { color: formatColor(el.fill).color }
            }
            if (el.outline) {
              plotArea.border = {
                pt: el.outline.width! / ratioPx2Pt.value,
                color: formatColor(el.outline.color!).color,
              }
            }
            options.plotArea = plotArea
          }

          if ((el.data.series.length > 1 && el.chartType !== 'scatter') || el.chartType === 'pie' || el.chartType === 'ring') {
            options.showLegend = true
            options.legendPos = 'b'
            options.legendColor = textColor
            options.legendFontSize = fontSize
          }

          let type = pptx.ChartType.bar
          if (el.chartType === 'bar') {
            type = pptx.ChartType.bar
            options.barDir = 'col'
            if (el.options?.stack) options.barGrouping = 'stacked'
          }
          else if (el.chartType === 'column') {
            type = pptx.ChartType.bar
            options.barDir = 'bar'
            if (el.options?.stack) options.barGrouping = 'stacked'
          }
          else if (el.chartType === 'line') {
            type = pptx.ChartType.line
            if (el.options?.lineSmooth) options.lineSmooth = true
          }
          else if (el.chartType === 'area') {
            type = pptx.ChartType.area
          }
          else if (el.chartType === 'radar') {
            type = pptx.ChartType.radar
          }
          else if (el.chartType === 'scatter') {
            type = pptx.ChartType.scatter
            options.lineSize = 0
          }
          else if (el.chartType === 'pie') {
            type = pptx.ChartType.pie
          }
          else if (el.chartType === 'ring') {
            type = pptx.ChartType.doughnut
            options.holeSize = 60
          }
          
          pptxSlide.addChart(type, chartData, options)
        }

        else if (el.type === 'table') {
          const displayData = getTableDisplayData(el.data)
          const hiddenCells = [...getHiddenTableCells(el.data)]

          const tableData = []

          const theme = el.theme
          let themeColor: FormatColor | null = null
          let subThemeColors: FormatColor[] = []
          if (theme) {
            themeColor = formatColor(theme.color)
            subThemeColors = getTableSubThemeColor(theme.color).map(item => formatColor(item))
          }

          for (let i = 0; i < el.data.length; i++) {
            const row = el.data[i]
            const _row = []

            for (let j = 0; j < row.length; j++) {
              const cell = row[j]
              const cellOptions: pptxgen.TableCellProps = {
                colspan: cell.colspan,
                rowspan: cell.rowspan,
                bold: cell.style?.bold || false,
                italic: cell.style?.em || false,
                underline: { style: cell.style?.underline ? 'sng' : 'none' },
                align: cell.style?.align || 'left',
                valign: cell.style?.vAlign || 'top',
                fontFace: formatFontFace(cell.style?.fontname || '微软雅黑'),
                fontSize: (cell.style?.fontsize ? parseFloat(cell.style.fontsize) : 14) / ratioPx2Pt.value,
              }
              let fillColor: FormatColor | null = null
              if (theme && themeColor) {
                let c: FormatColor
                if (i % 2 === 0) c = subThemeColors[1]
                else c = subThemeColors[0]

                if (theme.rowHeader && i === 0) c = themeColor
                else if (theme.rowFooter && i === el.data.length - 1) c = themeColor
                else if (theme.colHeader && j === 0) c = themeColor
                else if (theme.colFooter && j === row.length - 1) c = themeColor

                fillColor = c
              }
              if (cell.style?.backcolor) fillColor = formatColor(cell.style.backcolor)
              if (fillColor) {
                const { color, alpha } = fillColor
                cellOptions.fill = theme && alpha < 1
                  ? { color: tinycolor.mix('#ffffff', color, alpha * 100).toHexString() }
                  : { color, transparency: (1 - alpha) * 100 }
              }
              if (cell.style?.color) cellOptions.color = formatColor(cell.style.color).color

              if (!hiddenCells.includes(`${i}_${j}`)) {
                const text = formatHTML(serializeTableText(parseTableText(displayData[i][j].text)).replace(/<p><\/p>/g, '<p><br></p>'))
                const lineSpacingMultiple = (cell.style?.lineHeight ?? 1.5) / 1.15
                if (!text.length) text.push({ text: '' })
                for (const run of text) run.options = { ...run.options, lineSpacingMultiple }
                _row.push({
                  text: text.length ? text : '',
                  options: cellOptions,
                })
              }
            }
            if (_row.length) tableData.push(_row)
          }

          const padding = el.cellPadding || [5, 5, 5, 5]
          // pptxgenjs 3.x 根据上边距判定整组单位：不足 1 时用英寸，否则用磅。
          const marginRatio = padding[0] >= ratioPx2Inch.value ? ratioPx2Pt.value : ratioPx2Inch.value
          const options: pptxgen.TableProps = {
            objectName: xslidePptxObjectName(el.id),
            margin: padding.map(value => value / marginRatio) as TextInset,
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            colW: el.colWidths.map(item => el.width * item / ratioPx2Inch.value),
          }
          if (el.rowHeights?.length && tableData.length === el.data.length) {
            options.rowH = el.data.map((_, index) =>
              presentationTableRowHeight(el.rowHeights, index, el.cellMinHeight) / ratioPx2Inch.value)
          }
          if (el.theme) options.fill = { color: '#ffffff' }
          if (el.outline.width && el.outline.color) {
            options.border = {
              type: el.outline.style === 'solid' ? 'solid' : 'dash',
              pt: el.outline.width / ratioPx2Pt.value,
              color: formatColor(el.outline.color).color,
            }
          }

          pptxSlide.addTable(tableData, options)
        }
        
        else if (el.type === 'latex') {
          const container = document.createElement('div')
          const vm = createVNode(BaseLatexElement, { elementInfo: el }, null)
          render(vm, container)
          const svgRef = container.querySelector('svg')
          const base64SVG = svgRef ? svg2Base64(svgRef) : ''
          render(null, container)

          if (!base64SVG) continue

          const options: pptxgen.ImageProps = {
            objectName: xslidePptxObjectName(el.id),
            data: base64SVG,
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
          }
          if (el.link) {
            const linkOption = getLinkOption(el.link)
            if (linkOption) options.hyperlink = linkOption
          }

          pptxSlide.addImage(options)
        }
        
        else if (el.type === 'widget') {
          const common = {
            objectName: xslidePptxObjectName(el.id),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
          }
          if (el.poster) {
            pptxSlide.addImage({ ...common, data: getExportImage(el.poster) })
          }
          else {
            pptxSlide.addText(`网页组件\n${el.name || '未命名'}`, {
              ...common,
              align: 'center',
              valign: 'middle',
              color: '475569',
              fontSize: 14,
              fill: { color: 'F8FAFC' },
              line: { color: '94A3B8', dashType: 'dash' },
              margin: 8,
            })
          }
        }

        else if (!ignoreMedia && (el.type === 'video' || el.type === 'audio')) {
          const options: pptxgen.MediaProps = {
            objectName: xslidePptxObjectName(el.id),
            x: el.left / ratioPx2Inch.value,
            y: el.top / ratioPx2Inch.value,
            w: el.width / ratioPx2Inch.value,
            h: el.height / ratioPx2Inch.value,
            path: el.src,
            type: el.type,
          }
          if (el.type === 'video' && el.poster) options.cover = getExportImage(el.poster)

          const extMatch = el.src.match(/\.([a-zA-Z0-9]+)(?:[\?#]|$)/)
          if (extMatch && extMatch[1]) options.extn = extMatch[1]
          else if (el.ext) options.extn = el.ext
          
          const videoExts = ['avi', 'mp4', 'm4v', 'mov', 'wmv']
          const audioExts = ['mp3', 'm4a', 'mp4', 'wav', 'wma']
          if (options.extn && [...videoExts, ...audioExts].includes(options.extn)) {
            pptxSlide.addMedia(options)
          }
        }
      }
    }

    const content = await pptx.write({ outputType: 'arraybuffer' })
    if (!(content instanceof ArrayBuffer) && !(content instanceof Blob) && !(content instanceof Uint8Array)) {
      throw new Error('PPTX 生成器返回了不支持的文件类型')
    }
    const file = await postProcessPptxExport(content, embeddedPresentation)
    saveAs(file, `${embeddedPresentation.title}.pptx`)
  }

  const exportPPTX = (_slides: Slide[], masterOverwrite: boolean, ignoreMedia: boolean) => {
    if (exporting.value) return
    if (!_slides.length) {
      message.error('请至少选择一张幻灯片')
      return
    }
    exporting.value = true
    buildPPTX(_slides, masterOverwrite, ignoreMedia)
      .catch(error => message.error(exportImageErrorMessage(error)))
      .finally(() => exporting.value = false)
  }

  return {
    exporting,
    exportImage,
    exportImagePPTX,
    exportJSON,
    exportXSlide,
    exportPPTX,
  }
}
