import { readFile } from 'node:fs/promises'
import { localError } from './local-documents.mjs'
import { envSource, envValue } from './env.mjs'

const MAX_CONTEXT_BYTES = 600_000
const MAX_OPERATIONS = 200
const OPERATION_NAMES = new Set(['element.add', 'element.update', 'element.remove', 'element.order', 'slide.add', 'slide.update', 'slide.remove', 'slide.order'])

export const AI_SYSTEM_PROMPT = `You create and edit native XSlide presentations. Return one JSON object only, never Markdown.
For action=create return {"action":"create","summary":"short Chinese summary","content":<complete XSlide document>}.
For action=edit return {"action":"edit","summary":"short Chinese summary","operations":[<typed operations>]}.
Never emit JavaScript, arbitrary JSON patches, or extra fields at the root. Preserve every existing id, type, morphKey, source and unselected element unless the user explicitly requests a change.
Document coordinates use the supplied width and height, origin at top left. Every slide has a unique id and elements array. Text and shapes must stay inside the canvas with generous spacing and enough height for their font size.
For new presentations use schemaVersion 6, a complete theme, 6 slides by default, solid backgrounds, and native editable text/shape/chart/table elements. Do not make whole-slide screenshots. Prefer a restrained visual system with one accent color, strong titles, short body copy and varied layouts.
For create, honor task.context.requirements.slideCount when present and use its style as a visual and instructional direction. Keep every page distinct; a cover, agenda, content, practice and summary may be used only when they suit the request.
Text elements require type,id,left,top,width,height,rotate,content,defaultFontName,defaultColor. HTML may only contain p,span,br,strong,b,em,i,u,s,strike,sup,sub,ul,ol,li,div,a. Use inline font-size styles for deliberate typography.
Shape elements require type,id,left,top,width,height,rotate,viewBox:[w,h],path,fill. Rectangle path: M 0 0 L w 0 L w h L 0 h Z. Shape text is optional and requires content,defaultFontName,defaultColor,align.
Image URLs must already exist in the supplied document or task; never invent image URLs. Do not add widgets or external resources.
Edit operations are element.add {slideId,element}, element.update {slideId,elementId,props}, element.remove {slideId,elementId}, element.order {slideId,elementIds}, slide.add {afterSlideId?,slide?}, slide.update {slideId,props}, slide.remove {slideId}, slide.order {slideIds}.
Slide updates allow background,remark,notes,transition,turningMode,animations,animationTimeline,type,sectionTag. Element updates cannot change id,type,morphKey,source. Never leave dangling animation, link or Morph references. New content must be useful and specific to the user request.`

const cleanBaseUrl = value => {
  const url = new URL(String(value || '').trim().replace(/\/+$/, ''))
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw localError('invalid_ai_base_url', 400)
  if (url.username || url.password || url.search || url.hash) throw localError('invalid_ai_base_url', 400)
  return url.toString().replace(/\/$/, '')
}

export const normalizeAiSettings = input => {
  if (!input || typeof input !== 'object') throw localError('invalid_ai_settings', 400)
  const model = String(input.model || '').trim()
  if (!model || model.length > 160) throw localError('invalid_ai_model', 400)
  const apiKey = String(input.apiKey || '').trim()
  if (apiKey.length > 512) throw localError('invalid_ai_api_key', 400)
  return { baseUrl: cleanBaseUrl(input.baseUrl), model, apiKey, updatedAt: new Date().toISOString() }
}

const parseModelJson = raw => {
  const text = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(text)
  }
  catch {
    throw localError('ai_invalid_response', 502)
  }
}

const assertCandidate = candidate => {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw localError('ai_invalid_response', 502)
  if (typeof candidate.summary !== 'string' || candidate.summary.length > 500) throw localError('ai_invalid_response', 502)
  if (candidate.action === 'create') {
    if (!candidate.content || !Array.isArray(candidate.content.slides) || candidate.content.slides.length > 40) throw localError('ai_invalid_response', 502)
  }
  else if (candidate.action === 'edit') {
    if (!Array.isArray(candidate.operations) || !candidate.operations.length || candidate.operations.length > MAX_OPERATIONS || candidate.operations.some(item => !item || !OPERATION_NAMES.has(item.type))) throw localError('ai_invalid_response', 502)
  }
  else throw localError('ai_invalid_response', 502)
  if (JSON.stringify(candidate).length > 2_000_000) throw localError('ai_response_too_large', 502)
  return candidate
}

const completionUrl = baseUrl => baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`

export const requestAiDraft = async ({ settings, task, fetchImpl = fetch, signal }) => {
  if (!settings?.baseUrl || !settings?.model) throw localError('ai_not_configured', 409)
  const baseUrl = cleanBaseUrl(settings.baseUrl)
  if (!task || !['create', 'edit'].includes(task.action) || typeof task.instruction !== 'string' || !task.instruction.trim() || task.instruction.length > 8000) throw localError('invalid_ai_task', 400)
  if (task.action === 'edit' && (!task.context || typeof task.context !== 'object')) throw localError('invalid_ai_context', 400)
  if (JSON.stringify(task).length > MAX_CONTEXT_BYTES) throw localError('ai_context_too_large', 413)
  const headers = { 'Content-Type': 'application/json' }
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`
  const timeoutSignal = AbortSignal.timeout(120_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
  let response
  try {
    response = await fetchImpl(completionUrl(baseUrl), {
      method: 'POST', headers, redirect: 'error', signal: requestSignal,
      body: JSON.stringify({
        model: settings.model, temperature: 0.3,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(task) },
        ],
      }),
    })
  }
  catch (error) {
    if (signal?.aborted) throw localError('ai_cancelled', 499)
    throw localError(error?.name === 'TimeoutError' || requestSignal.reason?.name === 'TimeoutError' ? 'ai_timeout' : 'ai_service_unavailable', 502)
  }
  if (!response.ok) throw localError(response.status === 401 || response.status === 403 ? 'ai_authentication_failed' : response.status === 429 ? 'ai_rate_limited' : 'ai_service_unavailable', 502)
  let body
  try {
    body = await response.json()
  }
  catch {
    throw localError('ai_service_unavailable', 502)
  }
  const content = body?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw localError('ai_invalid_response', 502)
  const candidate = assertCandidate(parseModelJson(content))
  if (candidate.action !== task.action) throw localError('ai_invalid_response', 502)
  return candidate
}

export const initialAiSettings = async () => {
  const { value, file } = envSource('AI_API_KEY')
  return {
    baseUrl: envValue('AI_BASE_URL') || '',
    model: envValue('AI_MODEL') || '',
    apiKey: value || (file ? (await readFile(file, 'utf8')).trim() : ''),
  }
}
