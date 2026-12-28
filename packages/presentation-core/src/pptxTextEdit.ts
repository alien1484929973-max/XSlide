/* eslint-disable-next-line spaced-comment */
/// <reference lib="es2022.intl" />

type TextChange = { before: string; after: string }

const entities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
])

const validText = (value: string) => !/[^\t\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value)

const decode = (value: string) => {
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/.test(value)) return null
  const text = value.replace(/&([^;]+);/g, (_, code: string) => {
    const literal = entities.get(code)
    if (literal) return literal
    const point = Number(code.slice(1).replace(/^x/, '0x'))
    return String.fromCodePoint(point <= 0x10FFFF ? point : 0)
  })
  return validText(text) ? text : null
}

const encode = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null
const split = (text: string) => segmenter ? Array.from(segmenter.segment(text), item => item.segment) : Array.from(text)

// Keep unchanged letters in their original runs. A replacement inherits the
// replaced letters' styles in order, an insertion the preceding letter's style.
const distribute = (runs: string[], text: string) => {
  if (runs.length === 1) return [text]
  if (runs.join('') === text) return runs
  const original = runs.map(split)
  const from = original.flat()
  if (from.length !== split(runs.join('')).length) return null
  const owner = original.flatMap((run, index) => run.map(() => index))
  const to = split(text)
  const result = runs.map(() => '')
  let start = 0
  while (start < from.length && from[start] === to[start]) {
    result[owner[start]] += to[start]
    start++
  }
  let end = from.length
  let nextEnd = to.length
  while (end > start && nextEnd > start && from[end - 1] === to[nextEnd - 1]) {
    end--
    nextEnd--
  }
  for (let i = start; i < nextEnd; i++) {
    const index = owner[Math.min(i, end - 1)] ?? owner[0] ?? 0
    result[index] += to[i]
  }
  for (let i = end; i < from.length; i++) result[owner[i]] += from[i]
  return result
}

// An editor may coalesce adjacent XML runs with identical marks. Respect
// explicit style boundaries only if each falls exactly between native runs.
const distributeStyled = (runs: string[], changes: TextChange[]) => {
  const result: string[] = []
  let index = 0
  for (const change of changes) {
    const start = index
    let length = 0
    while (index < runs.length && length < change.before.length) length += runs[index++].length
    const group = runs.slice(start, index)
    if (!group.length || group.join('') !== change.before) return null
    const updated = distribute(group, change.after)
    if (!updated) return null
    for (const item of updated) result.push(item)
  }
  while (index < runs.length && !runs[index]) {
    result.push('')
    index++
  }
  return index === runs.length ? result : null
}

const textNode = (opening: string, value: string) => {
  let tag = opening.replace(/\/>$/, '>')
  if (/^[ \t]|[ \t]$/.test(value)) {
    const space = /\sxml:space\s*=\s*['"]\w+['"]/
    tag = space.test(tag) ? tag.replace(space, ' xml:space="preserve"') : tag.slice(0, -1) + ' xml:space="preserve">'
  }
  return tag + encode(value) + '</a:t>'
}

const patchParagraph = (xml: string, before: string, after: string, changes?: TextChange[]) => {
  const runs: string[] = []
  // Only ordinary runs may carry text. Paragraph and run properties are
  // retained verbatim, including the typing style at the end of a paragraph.
  const runPattern = /<a:r(?:\s[^<>]*)?>[\s\S]*?<\/a:r>/g
  const textPattern = /(<a:t(?:\s[^<>]*?)?\/>)|(<a:t(?:\s[^<>]*)?>)([^<]*)<\/a:t>/g
  const remainder = xml.replace(runPattern, '')
    .replace(/<a:(pPr|endParaRPr)(?:\s[^<>]*?)?(?:\/>|>[\s\S]*?<\/a:\1>)/g, '')
  if (!/^<a:p(?:\s[^<>]*?)?(?:\/>|>\s*<\/a:p>)$/.test(remainder)) return null
  for (const run of xml.matchAll(runPattern)) {
    const content = run[0].replace(/<a:rPr(?:\s[^<>]*?)?(?:\/>|>[\s\S]*?<\/a:rPr>)/, '')
    const nodes = Array.from(content.matchAll(textPattern))
    if (nodes.length !== 1 || !/^<a:r(?:\s[^<>]*)?>\s*<\/a:r>$/.test(content.replace(textPattern, ''))) return null
    const value = decode(nodes[0][3] ?? '')
    if (value === null) return null
    runs.push(value)
  }
  if (runs.length !== (xml.match(/<a:r(?=[\s/>])/g)?.length ?? 0) ||
      runs.length !== (xml.match(/<a:t(?=[\s/>])/g)?.length ?? 0) ||
      runs.join('') !== before) return null
  if (changes && changes.length > 1) {
    if (changes.map(change => change.before).join('') !== before ||
        changes.map(change => change.after).join('') !== after ||
        changes.some(change => !validText(change.after))) return null
  }
  else if (before === after) return xml
  if (!runs.length) {
    const run = '<a:r>' + textNode('<a:t>', after) + '</a:r>'
    if (/^<a:p[^<>]*\/>$/.test(xml)) return xml.slice(0, -2) + '>' + run + '</a:p>'
    return xml.replace(/<a:endParaRPr(?=[\s/>])|<\/a:p>/, tag => run + tag)
  }
  const updated = changes && changes.length > 1 ? distributeStyled(runs, changes) : distribute(runs, after)
  if (!updated) return null
  let i = 0
  return xml.replace(textPattern, (node, emptyTag, tag) => {
    const value = updated[i]
    return value === runs[i++] ? node : textNode(emptyTag ?? tag, value)
  })
}

/**
 * Patch a single DOM-validated p:sp or a:tc fragment without serializing its
 * surrounding XML. A stale baseline or unsupported text layout aborts the edit.
 */
export function patchPptxShapeText(
  shapeXml: string, before: string, after: string, changes?: TextChange[][],
): string | null {
  const root = /^<(p:sp|a:tc)(?=[\s>])/.exec(shapeXml)?.[1]
  if (!root || !shapeXml.endsWith('</' + root + '>') ||
      /<[!?]|<(?:a:fld|a:br|a14:m|m:\w+|mc:AlternateContent)(?=[\s/>])/.test(shapeXml) ||
      shapeXml.match(/<(?:p:sp|a:tc)(?=[\s/>])/g)?.length !== 1 ||
      shapeXml.match(/<[pa]:txBody(?=[\s/>])/g)?.length !== 1) return null
  const body = /<([pa]):txBody(?:\s[^<>]*)?>([\s\S]*?)<\/\1:txBody>/.exec(shapeXml)
  if (!body || body[1] !== root[0]) return null
  const oldLines = before.split('\n')
  const newLines = after.split('\n')
  if (oldLines.length !== newLines.length || !newLines.every(validText) ||
      (changes && changes.length !== oldLines.length) ||
      oldLines.length !== shapeXml.match(/<a:p(?=[\s/>])/g)?.length) return null
  const paragraphs = /<a:p(?:\s[^<>]*?)?\/>|<a:p(?:\s[^<>]*)?>[\s\S]*?<\/a:p>/g
  const remainder = body[2].replace(paragraphs, '')
    .replace(/<a:(bodyPr|lstStyle)(?:\s[^<>]*?)?(?:\/>|>[\s\S]*?<\/a:\1>)/g, '')
  if (remainder.trim()) return null
  let i = 0
  let failed = false
  const updated = body[0].replace(paragraphs, paragraph => {
    const result = patchParagraph(paragraph, oldLines[i], newLines[i], changes?.[i])
    i++
    if (result === null) failed = true
    return result ?? paragraph
  })
  if (failed || i !== oldLines.length) return null
  return shapeXml.replace(body[0], () => updated)
}
