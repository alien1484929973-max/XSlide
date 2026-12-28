import DOMPurify from 'dompurify'
import { nextTick } from 'vue'
import { useDocumentsStore, useMainStore, useScreenStore, useSlidesStore, useSnapshotStore } from '@/store'
import { serializePresentation } from '@/utils/presentation'
import { hasPendingMediaUploads } from '@/services/media'
import type { PresentationContent } from '@/types/cloud'
import type { PPTElement } from '@/types/slides'
import { applyAgentOperations, sanitizeAgentDocument } from './operations'
import { renderAgentPreview } from './preview'

export interface AiDraft {
  action: 'create' | 'edit'
  summary: string
  content?: PresentationContent
  operations?: Record<string, unknown>[]
}

export interface AiPreview {
  draft: AiDraft
  candidate: PresentationContent
  original: PresentationContent | null
  baseDocumentId: string
  baseFingerprint: string
  changedSlideIds: string[]
  operationCount: number
}

interface AiEditContext {
  scope: 'slide' | 'selection'
  documentId: string
  baseFingerprint: string
  slide: { id: string }
  elements: Array<{ id: string }>
}

const sanitizeHtml = (html: string) => DOMPurify.sanitize(html, {
  ALLOWED_TAGS: ['p', 'span', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sup', 'sub', 'ul', 'ol', 'li', 'div', 'a'],
  ALLOWED_ATTR: ['style', 'href', 'target', 'rel'],
  FORBID_ATTR: ['src', 'srcset'],
})
const contentJson = (content: PresentationContent) => JSON.stringify({ ...content, lastSlideIndex: undefined })
const fingerprint = async (content: PresentationContent) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contentJson(content)))
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('')
}

export const assertPortableAiSlides = (content: PresentationContent, original?: PresentationContent) => {
  for (const slide of content.slides) {
    const previousSlide = original?.slides.find(item => item.id === slide.id)
    if (slide.background?.image && JSON.stringify(slide.background.image) !== JSON.stringify(previousSlide?.background?.image)) throw new Error('AI 草稿新增或替换了背景媒体，请先提供已上传素材')
    for (const element of slide.elements) {
      if (!['image', 'video', 'audio', 'widget'].includes(element.type)) continue
      const previous = previousSlide?.elements.find(item => item.id === element.id)
      if (!previous) throw new Error('AI 草稿含未经提供的媒体或组件，请先添加素材')
      for (const key of ['src', 'poster', 'pattern', 'widgetId'] as const) {
        const nextResources = element as unknown as Record<string, unknown>
        const previousResources = previous as unknown as Record<string, unknown>
        if (JSON.stringify(nextResources[key]) !== JSON.stringify(previousResources[key])) throw new Error('AI 草稿新增或替换了媒体或组件，请先提供已上传素材')
      }
    }
  }
}

const textOf = (element: PPTElement) => {
  const html = element.type === 'text' ? element.content : element.type === 'shape' ? element.text?.content || '' : ''
  return DOMPurify.sanitize(html, { ALLOWED_TAGS: [], ALLOWED_ATTR: [] }).slice(0, 120)
}

export const createAiEditContext = async (scope: 'slide' | 'selection') => {
  const content = serializePresentation()
  const main = useMainStore()
  const slide = content.slides[content.lastSlideIndex || 0]
  if (!slide) throw new Error('没有可编辑的当前页')
  const ids = new Set(main.activeElementIdList)
  const selected = scope === 'selection' ? slide.elements.filter(element => ids.has(element.id)) : slide.elements
  if (scope === 'selection' && !selected.length) throw new Error('请先在画布中选择一个或多个元素')
  const slideContext = { ...slide, elements: selected }
  return {
    scope,
    documentId: useDocumentsStore().activeDocumentId,
    baseFingerprint: await fingerprint(content),
    width: content.width,
    height: content.height,
    theme: content.theme,
    slide: slideContext,
    elements: selected.map(element => ({ id: element.id, type: element.type, text: textOf(element) })),
    catalog: content.slides.map(item => ({ id: item.id, elementIds: item.elements.map(element => element.id) })),
  }
}

export const assertAiContextUnchanged = (context: AiEditContext, documentId: string, currentFingerprint: string) => {
  if (context.documentId !== documentId) throw new Error('生成期间已切换文稿，请重新生成')
  if (context.baseFingerprint !== currentFingerprint) throw new Error('文稿在生成期间发生变化，请基于最新内容重新生成')
}

export const assertAuthorizedAiOperations = (operations: Record<string, unknown>[], context: AiEditContext) => {
  const selected = new Set(context.elements.map(element => element.id))
  for (const operation of operations) {
    const slideOperation = String(operation.type).startsWith('slide.')
    if (slideOperation && context.scope === 'selection') throw new Error('选中元素模式不能增删或修改页面')
    if (context.scope === 'selection' && operation.type === 'element.order') throw new Error('选中元素模式不能改变未选元素的层级')
    if (operation.slideId && operation.slideId !== context.slide.id) throw new Error('模型试图修改未授权的页面，已拒绝')
    if (operation.afterSlideId && operation.afterSlideId !== context.slide.id) throw new Error('模型试图修改未授权的页面，已拒绝')
    if (operation.type === 'slide.order') throw new Error('局部修改不支持整稿重排')
    if (context.scope === 'selection' && ['element.update', 'element.remove'].includes(String(operation.type)) && !selected.has(String(operation.elementId))) throw new Error('模型试图修改未选中的元素，已拒绝')
  }
}

export const describeAiPreviewSlides = (original: PresentationContent | null, candidate: PresentationContent) => {
  const originalById = new Map(original?.slides.map(slide => [slide.id, slide]) || [])
  return candidate.slides.map(slide => ({
    id: slide.id,
    status: !originalById.has(slide.id) ? 'added' as const : JSON.stringify(slide) !== JSON.stringify(originalById.get(slide.id)) ? 'changed' as const : 'unchanged' as const,
  }))
}

export const requestAiDraft = async (payload: Record<string, unknown>, signal?: AbortSignal): Promise<AiDraft> => {
  const response = await fetch('/api/ai/generate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal,
  })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error || 'AI 暂时无法生成，请检查模型配置')
  return body as AiDraft
}

export const prepareAiPreview = async (draft: AiDraft, context?: AiEditContext): Promise<AiPreview> => {
  const original = serializePresentation()
  if (draft.action === 'create') {
    if (!draft.content) throw new Error('模型没有返回完整文稿')
    const candidate = sanitizeAgentDocument(draft.content, sanitizeHtml)
    assertPortableAiSlides(candidate)
    return { draft, candidate, original: null, baseDocumentId: '', baseFingerprint: '', changedSlideIds: candidate.slides.map(slide => slide.id), operationCount: candidate.slides.length }
  }
  if (!draft.operations?.length) throw new Error('模型没有返回修改操作')
  const baseFingerprint = await fingerprint(original)
  if (context) assertAiContextUnchanged(context, useDocumentsStore().activeDocumentId, baseFingerprint)
  if (context) assertAuthorizedAiOperations(draft.operations, context)
  const candidate = applyAgentOperations(original, draft.operations, sanitizeHtml).content
  assertPortableAiSlides(candidate, original)
  const changedSlideIds = describeAiPreviewSlides(original, candidate).filter(slide => slide.status !== 'unchanged').map(slide => slide.id)
  return {
    draft, candidate, original,
    baseDocumentId: useDocumentsStore().activeDocumentId,
    baseFingerprint,
    changedSlideIds,
    operationCount: draft.operations.length,
  }
}

export const applyAiPreview = async (preview: AiPreview) => {
  const documents = useDocumentsStore()
  if (documents.loading || documents.saveStatus === 'saving' || hasPendingMediaUploads()) throw new Error('文稿正在保存或上传，请稍后重试')
  if (useScreenStore().screening) throw new Error('请先退出放映')
  if (preview.draft.action === 'create') {
    if (!await documents.saveNow()) throw new Error(documents.error || '请先保存当前文稿，再创建新文稿')
    if (!await documents.createDocument(preview.candidate.title || 'AI 生成演示文稿', preview.candidate)) throw new Error(documents.error || '创建文稿失败，原稿未改变')
    return
  }
  const original = serializePresentation()
  if (documents.activeDocumentId !== preview.baseDocumentId || await fingerprint(original) !== preview.baseFingerprint) throw new Error('文稿已发生变化，请保留当前草稿并重新生成')
  const originalJson = contentJson(original)
  const documentId = documents.activeDocumentId
  const guard = () => {
    if (documents.activeDocumentId !== documentId || contentJson(serializePresentation()) !== originalJson || documents.saveStatus === 'saving') throw new Error('文稿已发生变化，未应用 AI 修改')
  }
  await useSnapshotStore().commitSlidesTransaction(preview.candidate.slides, guard, async () => {
    await nextTick()
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  })
  useMainStore().setActiveElementIdList([])
  const index = preview.candidate.slides.findIndex(slide => slide.id === preview.changedSlideIds[0])
  if (index >= 0) useSlidesStore().updateSlideIndex(index)
  await nextTick()
}

export const renderAiSlidePreview = (preview: AiPreview, slideId: string, source: 'original' | 'candidate' = 'candidate') => {
  const content = source === 'original' ? preview.original : preview.candidate
  if (!content) throw new Error('没有可对比的原稿')
  const index = content.slides.findIndex(slide => slide.id === slideId)
  if (index < 0) throw new Error('预览页面不存在')
  return renderAgentPreview(content, { slideIndex: index, width: 720 })
}
