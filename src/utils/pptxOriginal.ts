import isEqual from 'lodash/isEqual.js'
import type { PptxObjectChange, PptxOriginalPlan, PptxPageChange } from '@xslide/presentation-core'
import type { PresentationContent } from '@/types/cloud'
import type { PPTElement } from '@/types/slides'
import { parseTextBoxContent } from './prosemirror'
import { parseTableText } from './prosemirror/table'

export interface OriginalPptx {
  file: File
  remembered?: boolean
  baseline: PresentationContent
  exactIds: Set<string>
}

const parseContent = (html: string, table: boolean) => {
  if (table) return parseTableText(html)
  const root = document.createElement('div')
  root.innerHTML = html
  return parseTextBoxContent(root)
}

// The editor rewrites spans and normalizes colors on the first keystroke.
// Compare the actual editor paragraphs and marks rather than serialized HTML.
const richText = (html: string, table: boolean) => {
  const doc = parseContent(html, table)
  const paragraphs: string[] = []
  const runs: string[][] = []
  const styles: unknown[] = []
  doc.forEach(block => {
    if (block.type.name !== 'paragraph') throw new Error('列表或特殊段落已修改')
    const attrs = { ...block.attrs }
    if (attrs.align === 'left') attrs.align = ''
    const marks: unknown[] = []
    const fragments: string[] = []
    block.forEach(run => {
      if (!run.isText) throw new Error('包含特殊换行或非文字内容')
      marks.push(run.marks.map(mark => mark.toJSON()))
      fragments.push(run.textContent)
    })
    paragraphs.push(block.textContent)
    runs.push(fragments)
    styles.push({ attrs, marks })
  })
  return { text: paragraphs.join('\n'), styles, runs }
}

const compareText = (from: string, to: string, table = false) => {
  if (from === to) return
  const left = richText(from, table)
  const right = richText(to, table)
  if (!isEqual(left.styles, right.styles)) throw new Error('段落数量或文字样式有变化')
  if (isEqual(left.runs, right.runs)) return
  const runs = left.runs.map((row, i) => row.map((before, j) => ({ before, after: right.runs[i][j] })))
  return { before: left.text, after: right.text, runs }
}

const describeObject = (element: PPTElement) => {
  if (element.type === 'line') throw new Error('连接线已修改')
  const { left, top, width, height, rotate, ...properties } = element
  // ResizeObserver derives these dimensions, including on simple page visits.
  const auto = element.type === 'text' && !element.fixedHeight
  return {
    left, top, rotate,
    width: auto && element.vertical ? 0 : width,
    height: element.type === 'table' || (auto && !element.vertical) ? 0 : height,
    properties,
  }
}

const compareObject = (before: PPTElement, after: PPTElement) => {
  if (isEqual(before, after)) return
  const a = describeObject(before)
  const b = describeObject(after)
  const from = a.properties
  const to = b.properties
  const shapeId = before.source?.shapeId || ''
  const change: PptxObjectChange = { shapeId, kind: 'sp' }
  if (from.type === 'text' && to.type === 'text') {
    change.text = compareText(from.content, to.content)
    to.content = from.content
  }
  else if (from.type === 'shape' && to.type === 'shape') {
    if (from.text && to.text) {
      change.text = compareText(from.text.content, to.text.content)
      to.text = { ...to.text, content: from.text.content }
    }
  }
  else if (from.type === 'table' && to.type === 'table') {
    change.kind = 'graphicFrame'
    const cells: NonNullable<PptxObjectChange['cells']> = []
    to.data = to.data.map((row, i) => row.map((cell, j) => {
      const original = from.data[i]?.[j]
      if (!original) throw new Error('表格行列已修改')
      const edit = compareText(original.text, cell.text, true)
      if (edit) cells.push({ ...edit, row: i, column: j })
      return { ...cell, text: original.text }
    }))
    if (cells.length) change.cells = cells
  }
  else if (from.type === 'image' && to.type === 'image') change.kind = 'pic'
  else throw new Error('对象类型或内容不支持原版回写')
  if (!isEqual(from, to)) throw new Error('对象样式、结构或内容有变化')
  const delta = {
    x: b.left - a.left, y: b.top - a.top, width: b.width - a.width,
    height: b.height - a.height, rotation: b.rotate - a.rotate,
  }
  if (Object.values(delta).some(value => value !== 0)) {
    if (before.groupId) throw new Error('组合内对象的位置或尺寸有变化')
    if (from.type === 'table' && (delta.width || delta.rotation)) throw new Error('表格尺寸或角度已修改')
    change.move = delta
  }
  if (change.text || change.cells || change.move) return change
}

export const planOriginalPptx = (source: OriginalPptx, current: PresentationContent): PptxOriginalPlan => {
  const { baseline } = source
  if (current.width !== baseline.width || current.height !== baseline.height ||
      !isEqual(baseline.theme, current.theme)) throw new Error('画布大小或主题已修改')
  const indices = new Map(baseline.slides.map((slide, index) => [slide.id, index]))
  if (current.slides.length !== indices.size) throw new Error('已增加或删除页面')
  const changes: PptxPageChange[] = []
  const order = current.slides.map((slide, index) => {
    const page = indices.get(slide.id)
    if (page === undefined) throw new Error('页面已替换或重复')
    indices.delete(slide.id)
    const { elements: from, hidden, ...previous } = baseline.slides[page]
    const { elements: to, hidden: nextHidden, ...next } = slide
    const objects: PptxObjectChange[] = []
    try {
      if (!isEqual(previous, next)) throw new Error('背景、备注、动画或页面属性已修改')
      if (from.length !== to.length) throw new Error('已增加或删除对象')
      from.forEach((element, i) => {
        if (element.id !== to[i].id) throw new Error('对象或图层顺序已修改')
        const change = compareObject(element, to[i])
        if (!change) return
        if (!source.exactIds.has(element.id) || element.source?.slideIndex !== page ||
            !/^\d+$/.test(change.shapeId)) throw new Error('无法精确定位原始对象')
        objects.push(change)
      })
    }
    catch (error) {
      throw new Error('第 ' + (index + 1) + ' 页，' + (error instanceof Error ? error.message : '无法回写此页'))
    }
    const visibility = !!hidden !== !!nextHidden
    if (objects.length || visibility) changes.push({ page, objects, hidden: visibility ? !!nextHidden : undefined })
    return page
  })
  return { changes, order, width: baseline.width }
}
