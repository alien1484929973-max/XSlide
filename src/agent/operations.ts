import { nanoid } from 'nanoid'
import { CURRENT_PRESENTATION_SCHEMA_VERSION } from '@xslide/presentation-core'
import { validatePlayerDocument } from 'xslide-presentation-player'
import type { PresentationContent } from '@/types/cloud'
import type { PPTElement, Slide } from '@/types/slides'
import { detachMovedLineConnections, resolveLineConnections } from '@/utils/element'

export class AgentEditError extends Error {
  constructor(public code: string, message = code) {
    super(message)
  }
}

type JsonObject = Record<string, unknown>
export type AgentOperation =
  | { type: 'element.add', slideId: string, element: JsonObject }
  | { type: 'element.update', slideId: string, elementId: string, props: JsonObject }
  | { type: 'element.remove', slideId: string, elementId: string }
  | { type: 'element.order', slideId: string, elementIds: string[] }
  | { type: 'slide.add', afterSlideId?: string, slide?: JsonObject }
  | { type: 'slide.update', slideId: string, props: JsonObject }
  | { type: 'slide.remove', slideId: string }
  | { type: 'slide.order', slideIds: string[] }

export const AGENT_OPERATION_NAMES = ['element.add', 'element.update', 'element.remove', 'element.order', 'slide.add', 'slide.update', 'slide.remove', 'slide.order'] as const
const elementTypes = new Set(['text', 'image', 'shape', 'line', 'chart', 'table', 'latex', 'video', 'audio', 'widget'])
const slideProperties = new Set(['background', 'remark', 'notes', 'transition', 'turningMode', 'animations', 'animationTimeline', 'type', 'sectionTag'])
const immutableElementProperties = new Set(['id', 'type', 'morphKey', 'source'])
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const fail = (code: string, message?: string): never => {
  throw new AgentEditError(code, message)
}
const object = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const validId = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 200

export const assertSafeAgentJson = (value: unknown, depth = 0): void => {
  if (depth > 40) fail('invalid_json', 'JSON nesting exceeds 40 levels')
  if (typeof value === 'number' && !Number.isFinite(value)) fail('invalid_number')
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('unsafe_property', key)
    assertSafeAgentJson(child, depth + 1)
  }
}

const assertResource = (value: unknown, allowTransient = false) => {
  if (value === undefined || value === '') return
  if (typeof value !== 'string') fail('invalid_resource_url')
  if (allowTransient && /^(?:data:|blob:)/i.test(value as string)) return
  try {
    const url = new URL(value as string)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('invalid_resource_url')
  }
  catch {
    fail('invalid_resource_url', 'Upload media first and use its absolute http(s) URL')
  }
}

function assertElement(value: unknown, allowTransient: boolean): asserts value is PPTElement {
  if (!object(value) || !validId(value.id) || !elementTypes.has(value.type as string)) fail('invalid_element')
  const element = value as JsonObject
  if (![element.left, element.top, element.width].every(finite) || (element.width as number) < 0) fail('invalid_geometry')
  if (element.type !== 'line' && (!finite(element.height) || element.height < 0 || !finite(element.rotate))) fail('invalid_geometry')
  if (element.type === 'text' && (typeof element.content !== 'string' || typeof element.defaultFontName !== 'string' || typeof element.defaultColor !== 'string')) fail('invalid_text')
  if ((element.type === 'shape' || element.type === 'latex') && (typeof element.path !== 'string' || !Array.isArray(element.viewBox) || element.viewBox.length !== 2 || !element.viewBox.every(finite))) fail('invalid_shape')
  if (element.type === 'line' && ![element.start, element.end, element.points].every(item => Array.isArray(item) && item.length === 2)) fail('invalid_line')
  if (element.type === 'table' && (!Array.isArray(element.data) || !element.data.every(Array.isArray) || !Array.isArray(element.colWidths))) fail('invalid_table')
  if (element.type === 'chart' && (!object(element.data) || !Array.isArray(element.data.series) || !Array.isArray(element.data.labels) || !Array.isArray(element.data.legends) || !Array.isArray(element.themeColors))) fail('invalid_chart')
  if (element.type === 'widget' && (!validId(element.widgetId) || !object(element.widgetScroll))) fail('invalid_widget')
  for (const key of ['src', 'poster', 'pattern']) assertResource(element[key], allowTransient)
  if (object(element.link) && element.link.type === 'web') assertResource(element.link.target)
  if (element.type === 'shape' && element.text !== undefined && (!object(element.text) || typeof element.text.content !== 'string')) fail('invalid_shape_text')
}

// This checks the agent boundary without using migration defaults to hide missing fields.
// Existing editor content may still contain transient media awaiting the normal save flow.
export function assertAgentDocument(value: unknown, allowTransient = false): asserts value is PresentationContent {
  assertSafeAgentJson(value)
  if (!object(value) || !Number.isInteger(value.schemaVersion) || (value.schemaVersion as number) < 1 || (value.schemaVersion as number) > CURRENT_PRESENTATION_SCHEMA_VERSION) fail('unsupported_schema')
  const document = value as JsonObject
  if (!finite(document.width) || document.width <= 0 || !finite(document.height) || document.height <= 0) fail('invalid_canvas')
  if (typeof document.title !== 'string' || !object(document.theme) || !Array.isArray(document.theme.themeColors)) fail('invalid_presentation')
  if (!Array.isArray(document.slides) || !document.slides.length || document.slides.length > 1000) fail('invalid_slides')
  const ids = new Set<string>()
  for (const value of document.slides as unknown[]) {
    if (!object(value) || !validId(value.id) || ids.has(value.id) || !Array.isArray(value.elements) || value.elements.length > 2000) fail('invalid_slide')
    const slide = value as JsonObject & { id: string, elements: unknown[] }
    ids.add(slide.id)
    const elementIds = new Set<string>()
    for (const element of slide.elements) {
      assertElement(element, allowTransient)
      if (elementIds.has(element.id)) fail('duplicate_element_id', element.id)
      elementIds.add(element.id)
    }
    if (object(slide.background) && object(slide.background.image)) assertResource(slide.background.image.src, allowTransient)
  }
  const errors = validatePlayerDocument(value)
  if (errors.length) fail('invalid_presentation', errors.join(' '))
}

const sanitizeElement = (element: JsonObject, sanitizeHtml: (html: string) => string) => {
  if (element.type === 'text' && typeof element.content === 'string') element.content = sanitizeHtml(element.content)
  if (element.type === 'shape' && object(element.text) && typeof element.text.content === 'string') element.text.content = sanitizeHtml(element.text.content)
  for (const key of ['src', 'poster', 'pattern']) assertResource(element[key])
  if (object(element.link) && element.link.type === 'web') assertResource(element.link.target)
}

const referenceIssues = (document: PresentationContent) => {
  const issues = new Set<string>()
  const pageIds = new Set(document.slides.map(slide => slide.id))
  let previousVisibleIds = new Set<string>()
  for (const slide of document.slides) {
    const ids = new Set(slide.elements.map(element => element.id))
    const groups = new Set(slide.elements.flatMap(element => element.groupId ? [element.groupId] : []))
    const animations = [...(slide.animations || []), ...(slide.animationTimeline?.animations || [])]
    for (const animation of animations) {
      const target = animation.target
      const id = target?.elementId || ('elId' in animation ? animation.elId : undefined)
      if (target?.groupId ? !groups.has(target.groupId) : id && !ids.has(id)) issues.add(`${slide.id}:animation:${animation.id}`)
    }
    for (const element of slide.elements) {
      if (element.link?.type === 'slide' && !pageIds.has(element.link.target)) issues.add(`${slide.id}:link:${element.id}`)
    }
    for (const link of slide.transition?.morph?.links || []) {
      if (!ids.has(link.toElementId) || !previousVisibleIds.has(link.fromElementId)) issues.add(`${slide.id}:morph:${link.fromElementId}:${link.toElementId}`)
    }
    if (!slide.hidden) previousVisibleIds = ids
    for (const id of slide.transition?.morph?.excludedToElementIds || []) {
      if (!ids.has(id)) issues.add(`${slide.id}:morph-exclusion:${id}`)
    }
  }
  return issues
}

export const sanitizeAgentDocument = (input: unknown, sanitizeHtml: (html: string) => string) => {
  assertAgentDocument(input)
  const content = clone(input)
  for (const slide of content.slides) for (const element of slide.elements) sanitizeElement(element as unknown as JsonObject, sanitizeHtml)
  const issues = referenceIssues(content)
  if (issues.size) fail('dangling_reference', [...issues].join(', '))
  return content
}

const orderItems = <T extends { id: string }>(items: T[], ids: unknown): T[] => {
  if (!Array.isArray(ids) || ids.length !== items.length || new Set(ids).size !== items.length || ids.some(id => !items.some(item => item.id === id))) fail('invalid_order')
  return (ids as string[]).map(id => items.find(item => item.id === id)!)
}

export const applyAgentOperations = (input: PresentationContent, operations: unknown, sanitizeHtml: (html: string) => string) => {
  assertSafeAgentJson(operations)
  if (!Array.isArray(operations) || !operations.length || operations.length > 200) fail('invalid_operations', 'Provide 1–200 operations')
  const content = clone(input)
  const created: Array<{ type: 'slide' | 'element', id: string }> = []
  for (const operation of operations as unknown[]) {
    if (!object(operation) || !AGENT_OPERATION_NAMES.includes(operation.type as typeof AGENT_OPERATION_NAMES[number])) fail('unknown_operation')
    const op = operation as unknown as AgentOperation
    if (op.type === 'slide.order') {
      content.slides = orderItems(content.slides, op.slideIds)
      continue
    }
    if (op.type === 'slide.add') {
      if (op.slide !== undefined && !object(op.slide)) fail('invalid_slide')
      const slide = { id: nanoid(10), elements: [], ...clone(op.slide || {}) } as Slide
      if (content.slides.some(item => item.id === slide.id)) fail('duplicate_slide_id', slide.id)
      if (!Array.isArray(slide.elements)) fail('invalid_slide')
      for (const element of slide.elements) sanitizeElement(element as unknown as JsonObject, sanitizeHtml)
      let index = content.slides.length
      if (op.afterSlideId !== undefined) {
        index = content.slides.findIndex(item => item.id === op.afterSlideId) + 1
        if (!index) fail('slide_not_found', op.afterSlideId)
      }
      content.slides.splice(index, 0, slide)
      created.push({ type: 'slide', id: slide.id })
      continue
    }
    const slide = content.slides.find(item => item.id === op.slideId)
    if (!slide) fail('slide_not_found', op.slideId)
    if (op.type === 'slide.remove') {
      if (content.slides.length === 1) fail('cannot_remove_last_slide')
      content.slides = content.slides.filter(item => item.id !== op.slideId)
    }
    else if (op.type === 'slide.update') {
      if (!object(op.props) || Object.keys(op.props).some(key => !slideProperties.has(key))) fail('invalid_slide_properties')
      Object.assign(slide!, clone(op.props))
      if (slide!.background?.image) assertResource(slide!.background.image.src)
    }
    else if (op.type === 'element.add') {
      if (!object(op.element)) fail('invalid_element')
      const defaults = op.element.type === 'text' ? { defaultFontName: content.theme.fontName, defaultColor: content.theme.fontColor } : op.element.type === 'image' ? { fixedRatio: true } : {}
      const element = { id: nanoid(10), morphKey: nanoid(10), rotate: 0, ...defaults, ...clone(op.element) } as unknown as PPTElement
      if (slide!.elements.some(item => item.id === element.id)) fail('duplicate_element_id', element.id)
      sanitizeElement(element as unknown as JsonObject, sanitizeHtml)
      slide!.elements.push(element)
      created.push({ type: 'element', id: element.id })
    }
    else if (op.type === 'element.order') slide!.elements = orderItems(slide!.elements, op.elementIds)
    else {
      const element = slide!.elements.find(item => item.id === op.elementId)
      if (!element) fail('element_not_found', op.elementId)
      if (op.type === 'element.remove') slide!.elements = slide!.elements.filter(item => item.id !== op.elementId)
      else {
        if (!object(op.props) || Object.keys(op.props).some(key => immutableElementProperties.has(key))) fail('immutable_element_identity')
        const previousElements = clone(slide!.elements)
        Object.assign(element!, clone(op.props))
        // Only incoming fields are sanitized. Unselected rich text stays byte-for-byte intact.
        sanitizeElement({ type: element!.type, ...clone(op.props) }, sanitizeHtml)
        if (element!.type === 'text' && typeof op.props.content === 'string') element!.content = sanitizeHtml(op.props.content)
        if (element!.type === 'shape' && object(op.props.text) && typeof op.props.text.content === 'string') element!.text!.content = sanitizeHtml(op.props.text.content)
        if ('left' in op.props || 'top' in op.props) slide!.elements = detachMovedLineConnections(slide!.elements, previousElements)
      }
    }
  }
  const existingIssues = referenceIssues(input)
  const newIssues = [...referenceIssues(content)].filter(issue => !existingIssues.has(issue))
  if (newIssues.length) fail('dangling_reference', `Remove dependent references in the same batch: ${newIssues.join(', ')}`)
  content.slides = content.slides.map(slide => ({ ...slide, elements: resolveLineConnections(slide.elements) }))
  content.lastSlideIndex = Math.min(content.lastSlideIndex || 0, content.slides.length - 1)
  assertAgentDocument(content, true)
  return { content, created }
}
