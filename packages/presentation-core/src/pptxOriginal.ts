import JSZip from 'jszip'
import { browserXmlRuntime, orderedSlideFiles, type PptxXmlRuntime } from './pptx'
import { findEmbeddedPresentationDocument } from './pptxPackage'
import { patchPptxShapeText } from './pptxTextEdit'

export interface PptxTextChange {
  before: string
  after: string
  runs?: { before: string; after: string }[][]
}

export interface PptxObjectChange {
  shapeId: string
  kind: 'sp' | 'pic' | 'graphicFrame'
  text?: PptxTextChange
  cells?: (PptxTextChange & { row: number; column: number })[]
  // Deltas in editor units, before rounding to native units.
  move?: { x: number; y: number; width: number; height: number; rotation: number }
}

export interface PptxPageChange {
  page: number
  hidden?: boolean
  objects: PptxObjectChange[]
}

export interface PptxOriginalPlan {
  width: number
  order: number[]
  changes: PptxPageChange[]
}

const fail = (reason: string): never => {
  throw new Error(reason)
}

const readXml = (runtime: PptxXmlRuntime, xml: string, root: string) => {
  const doc = runtime.parse(xml)
  if (doc.documentElement?.nodeName !== root || doc.getElementsByTagName('parsererror').length ||
      /<!(?:DOCTYPE|\[CDATA\[|--)|<\?(?!xml\s)/.test(xml)) fail('原文件包含无法安全改写的 XML 结构')
  return doc
}

// Consume quoted values in full. Names and accessibility descriptions can
// themselves contain strings like id='3' or show='0'.
const attribute = (tag: string, name: string) => {
  for (const match of tag.matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (match[1] !== name || match.index === undefined) continue
    const value = match[2] ?? match[3]
    const end = match.index + match[0].length - 1
    return { value, replace: (next: string) => tag.slice(0, end - value.length) + next + tag.slice(end) }
  }
}

const updateNumber = (tag: string, name: string, delta: number, positive = false) => {
  if (!delta) return tag
  const attr = attribute(tag, name)
  if (attr ? !/^-?\d+$/.test(attr.value) : name !== 'rot') return fail('对象缺少原始位置或尺寸')
  const result = Number(attr?.value ?? 0) + Math.round(delta)
  if (!Number.isSafeInteger(result) || (positive && result < 1)) return fail('尺寸或位置超出范围')
  return attr ? attr.replace(String(result)) : tag.replace(/\/?>$/, end => ' rot="' + result + '"' + end)
}

// Patch only the shape's own transform. Group children use an unrelated coordinate
// system. Placeholders may inherit a transform without having one of their own.
const transform = (xml: string, move: NonNullable<PptxObjectChange['move']>, scale: number) => {
  const matches = xml.match(/<([ap]):xfrm\b[^>]*>[\s\S]*?<\/\1:xfrm>/g)
  if (matches?.length !== 1 || !Object.values(move).every(Number.isFinite)) return fail('无法确定原始坐标')
  const old = matches[0]
  if (old.match(/<a:off\b/g)?.length !== 1 || old.match(/<a:ext\b/g)?.length !== 1) return fail('没有独立的位置或尺寸')
  const next = old
    .replace(/^<[ap]:xfrm\b[^>]*>/, tag => updateNumber(tag, 'rot', move.rotation * 60000))
    .replace(/<a:off\b[^>]*>/, tag => updateNumber(updateNumber(tag, 'x', move.x * scale), 'y', move.y * scale))
    .replace(/<a:ext\b[^>]*>/, tag => updateNumber(updateNumber(tag, 'cx', move.width * scale, true), 'cy', move.height * scale, true))
  return xml.replace(old, () => next)
}

const writeText = (xml: string, text: PptxTextChange) =>
  patchPptxShapeText(xml, text.before, text.after, text.runs) ?? fail('原始文字、段落或字段不匹配')

const writeCells = (xml: string, cells: NonNullable<PptxObjectChange['cells']>) => {
  const edits = new Map(cells.map(cell => [cell.row + '/' + cell.column, cell]))
  if (edits.size !== cells.length || xml.match(/<a:tbl\b/g)?.length !== 1 ||
      /<(?:a:tc|a:tr)\b[^>]*\/>|\s(?:vMerge|hMerge|gridSpan|rowSpan)\s*=/.test(xml)) return fail('暂不能回写合并或特殊表格')
  let row = -1
  const result = xml.replace(/<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g, tr => {
    row++
    let column = -1
    return tr.replace(/<a:tc\b[^>]*>[\s\S]*?<\/a:tc>/g, tc => {
      const key = row + '/' + (++column)
      const change = edits.get(key)
      if (!change) return tc
      edits.delete(key)
      return writeText(tc, change)
    })
  })
  if (edits.size) return fail('找不到目标单元格')
  return result
}

const updatePage = (xml: string, change: PptxPageChange, scale: number, runtime: PptxXmlRuntime) => {
  const doc = readXml(runtime, xml, 'p:sld')
  if (change.hidden !== undefined) {
    xml = xml.replace(/<p:sld\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/, tag => {
      const attr = attribute(tag, 'show')
      const value = change.hidden ? '0' : '1'
      return attr ? attr.replace(value) : tag.replace(/>$/, ' show="' + value + '">')
    })
  }
  const targets = new Map(change.objects.map(object => [object.shapeId, object]))
  if (targets.size !== change.objects.length) return fail('重复的目标对象')
  for (const target of Array.from(doc.getElementsByTagName('p:spTgt'))) {
    const edit = targets.get(target.getAttribute('spid') || '')
    if (!edit || !target.getElementsByTagName('p:charRg').length) continue
    const changedLength = (text: PptxTextChange) => text.before.length !== text.after.length
    if ((edit.text && changedLength(edit.text)) || edit.cells?.some(changedLength)) {
      return fail('原动画按字符定位，改动字数后无法保证动画位置')
    }
  }
  const seen = new Set<string>()
  for (const prop of Array.from(doc.getElementsByTagName('p:cNvPr'))) {
    const id = prop.getAttribute('id') || ''
    const edit = targets.get(id)
    if (!edit) continue
    const shape = prop.parentNode?.parentNode
    if (seen.has(id) || shape?.nodeName !== 'p:' + edit.kind ||
        (shape.parentNode?.nodeName !== 'p:spTree' && (edit.move || shape.parentNode?.nodeName !== 'p:grpSp'))) {
      return fail('目标对象不唯一、类型不符或位于组合坐标系中')
    }
    seen.add(id)
  }
  if (seen.size !== targets.size) return fail('无法定位原始对象')
  // Leave namespace declarations, timing, extensions and unrelated markup verbatim.
  xml = xml.replace(/<p:(sp|pic|graphicFrame)\b[^>]*>[\s\S]*?<\/p:\1>/g, (source, kind: string) => {
    const tag = /<p:cNvPr\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/.exec(source)?.[0]
    const id = tag && attribute(tag, 'id')?.value
    if (!id) return source
    const edit = targets.get(id)
    if (!edit || kind !== edit.kind) return source
    if (source.match(/<p:cNvPr\b/g)?.length !== 1 || /<p:(sp|pic|graphicFrame)\b[^>]*\/>/.test(source)) return fail('对象结构不明确')
    targets.delete(id)
    let result = source
    if (edit.text) result = writeText(result, edit.text)
    if (edit.cells) result = writeCells(result, edit.cells)
    if (edit.move) result = transform(result, edit.move, scale)
    return result
  })
  if (targets.size) return fail('原始对象的 XML 格式不受支持')
  readXml(runtime, xml, 'p:sld')
  return xml
}

const reorder = (xml: string, order: number[]) => {
  if (/<(?:\w+:)?sectionLst\b/.test(xml)) return fail('带分节的文稿暂不支持调整页序')
  const list = /<p:sldIdLst\b[^>]*>[\s\S]*?<\/p:sldIdLst>/.exec(xml)?.[0]
  const ids = list?.match(/<p:sldId\b[^>]*\/>/g)
  if (!list || ids?.length !== order.length) return fail('无法定位原始页序')
  let i = 0
  return xml.replace(list, () => list.replace(/<p:sldId\b[^>]*\/>/g, () => ids[order[i++]]))
}

// Unmodified documents bypass JSZip entirely. For edits, build into a fresh
// archive in memory and release it only after every requested edit succeeds.
export const writeOriginalPptx = async (source: ArrayBuffer, plan: PptxOriginalPlan, runtime = browserXmlRuntime()) => {
  const { order, changes, width } = plan
  const reordered = order.some((page, i) => page !== i)
  if (!changes.length && !reordered) return source
  const zip = await JSZip.loadAsync(source)
  if (findEmbeddedPresentationDocument(zip)) return fail('此文件带有独立的互动原稿')
  if (zip.file(/^_xmlsignatures\/|vbaProject\.bin$/i).length) return fail('无法保留数字签名或宏')
  const paths = await orderedSlideFiles(zip, runtime)
  if (!paths.length || paths.length !== order.length || new Set(paths).size !== paths.length ||
      new Set(order).size !== paths.length || order.some(i => !Number.isInteger(i) || !paths[i])) return fail('原始页面数量或顺序不匹配')
  const manifest = await zip.file('ppt/presentation.xml')?.async('string')
  if (!manifest) return fail('缺少演示文稿信息')
  const doc = readXml(runtime, manifest, 'p:presentation')
  const scale = Number(doc.getElementsByTagName('p:sldSz')[0]?.getAttribute('cx')) / width
  if (!Number.isFinite(scale) || scale <= 0) return fail('页面尺寸无效')
  if (reordered) zip.file('ppt/presentation.xml', reorder(manifest, order))
  for (const change of changes) {
    const path = paths[change.page]
    const xml = await zip.file(path)?.async('string')
    if (!xml) return fail('无法读取原始页面')
    try {
      zip.file(path, updatePage(xml, change, scale, runtime), { createFolders: false })
    }
    catch (error) {
      return fail('第 ' + (order.indexOf(change.page) + 1) + ' 页，' + (error instanceof Error ? error.message : '写入失败'))
    }
  }
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}
