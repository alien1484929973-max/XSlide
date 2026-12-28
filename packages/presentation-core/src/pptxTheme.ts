import type JSZip from 'jszip'
import type { PptxXmlRuntime } from './pptx'

type Theme = { latin: string; hans: string; tints: Map<string, Map<string, string>> }

const elements = (root: Element | Document, local: string) => Array.from(root.getElementsByTagNameNS('*', local))

// DrawingML tint mixes with white in linear RGB, not directly in sRGB.
const tint = (color: string, weight: number) => '#' + color.replace(/../g, channel => {
  const rgb = parseInt(channel, 16) / 255
  const linear = rgb <= 0.04045 ? rgb / 12.92 : ((rgb + 0.055) / 1.055) ** 2.4
  const value = linear * weight + 1 - weight
  const result = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
  return Math.round(255 * result).toString(16).padStart(2, '0')
})

// Resolve only the unambiguous single-master case. Notes and handout themes
// need not match the slide master, and may use lower part numbers.
export const readPptxTheme = async (zip: JSZip, runtime: PptxXmlRuntime): Promise<Theme | undefined> => {
  const masters = zip.file(/^ppt\/slideMasters\/_rels\/slideMaster\d+\.xml\.rels$/)
  if (masters.length !== 1) return
  const rels = runtime.parse(await masters[0].async('string'))
  const themePath = elements(rels, 'Relationship').find(node =>
    node.getAttribute('Type')?.endsWith('/theme') && node.getAttribute('TargetMode') !== 'External',
  )?.getAttribute('Target')?.match(/^(?:\.\.\/|\/ppt\/)(theme\/theme\d+\.xml)$/)?.[1]
  if (!themePath) return
  const theme = await zip.file('ppt/' + themePath)?.async('string')
  if (!theme) return
  const doc = runtime.parse(theme)
  const minor = elements(doc, 'minorFont')[0]
  const latin = minor && elements(minor, 'latin')[0]?.getAttribute('typeface')
  const hans = minor && (elements(minor, 'ea')[0]?.getAttribute('typeface') ||
    elements(minor, 'font').find(node => node.getAttribute('script') === 'Hans')?.getAttribute('typeface'))
  const result: Theme = { latin: latin || '', hans: hans || '', tints: new Map() }
  const styles = await zip.file('ppt/tableStyles.xml')?.async('string')
  const scheme = elements(doc, 'clrScheme')[0]
  if (!styles || !scheme) return result
  for (const style of elements(runtime.parse(styles), 'tblStyle')) {
    const table = new Map<string, string>()
    for (const fill of elements(style, 'solidFill')) {
      if ((fill.parentNode as Element | null)?.localName !== 'fill') continue
      const ref = elements(fill, 'schemeClr')[0]
      const slot = ref?.getAttribute('val')
      if (!slot || !/^accent[1-6]$/.test(slot)) continue
      const accent = elements(scheme, slot)[0]
      const rgb = accent && elements(accent, 'srgbClr')[0]?.getAttribute('val')
      const percent = elements(ref, 'tint')[0]?.getAttribute('val')
      if (!rgb || !/^[0-9a-f]{6}$/i.test(rgb) || !percent ||
          Array.from(ref.childNodes).filter(child => child.nodeType === 1).length !== 1) continue
      const weight = Number(percent) / 100000
      if (weight <= 0 || weight >= 1 || !Number.isFinite(weight)) continue
      // Match the linear byte interpolation currently returned by pptxtojson.
      const legacy = '#' + rgb.replace(/../g, v => Math.round(255 + (parseInt(v, 16) - 255) * weight).toString(16).padStart(2, '0'))
      table.set(legacy, tint(rgb, weight))
    }
    const id = style.getAttribute('styleId')
    if (id && table.size) result.tints.set(id, table)
  }
  return result
}

export interface PptxTypography {
  latin?: string
  hans?: string
  tableTints?: Map<string, string>
  explicitFills?: Set<string>
}

export const pptxTypography = (shape: Element, theme?: Theme): PptxTypography | undefined => {
  if (!theme) return
  const result: PptxTypography = {}
  if (theme.hans && theme.latin && !elements(shape, 'ea').length &&
      !elements(shape, 'ph').length && !elements(shape, 'fontRef').some(node => node.getAttribute('idx') === 'major') &&
      elements(shape, 'rPr').some(node => node.getAttribute('lang') === 'zh-CN')) {
    result.latin = theme.latin
    result.hans = theme.hans
  }
  const id = elements(shape, 'tableStyleId')[0]?.textContent?.trim()
  const tints = id && theme.tints.get(id)
  if (tints) {
    result.tableTints = tints
    const explicit = new Set<string>()
    elements(shape, 'tr').forEach((row, i) => elements(row, 'tc').forEach((cell, j) => {
      const props = elements(cell, 'tcPr')[0]
      if (props && elements(props, 'solidFill').length) explicit.add(i + '/' + j)
    }))
    result.explicitFills = explicit
  }
  return Object.keys(result).length ? result : undefined
}
