<template>
  <section class="ai-workspace" aria-label="AI 创作工作区">
    <header class="workspace-header">
      <div class="heading"><i-icon-park-outline:magic /><strong>AI 创作</strong></div>
      <div class="header-actions">
        <button class="icon-button" type="button" title="模型设置" aria-label="模型设置" @click="settingsOpen = !settingsOpen"><i-icon-park-outline:setting /></button>
        <button class="icon-button" type="button" title="返回属性面板" aria-label="返回属性面板" @click="mainStore.setAIWorkspaceState(false)"><i-icon-park-outline:right /></button>
      </div>
    </header>
    <div v-if="settingsOpen" class="settings-panel">
      <div class="section-heading">模型连接</div>
      <form @submit.prevent="saveSettings()">
        <label for="ai-base-url">接口地址</label>
        <input id="ai-base-url" v-model="settingsForm.baseUrl" placeholder="https://example.com/v1" :disabled="settingsSaving">
        <label for="ai-model">模型名称</label>
        <input id="ai-model" v-model="settingsForm.model" placeholder="模型供应方提供的名称" :disabled="settingsSaving">
        <label for="ai-key">{{ settings?.keyConfigured ? '替换 API Key' : 'API Key' }}</label>
        <input id="ai-key" v-model="settingsForm.apiKey" type="password" autocomplete="new-password" :placeholder="settings?.keyConfigured ? '留空保留已有 Key' : '本机保存，不进入浏览器存储'" :disabled="settingsSaving">
        <p class="settings-note">课件要求会发送到上方 OpenAI 兼容接口。密钥仅保存在本机私有目录。</p>
        <p v-if="settingsError" class="error" role="alert">{{ settingsError }}</p>
        <div class="settings-actions">
          <Button size="small" type="primary" nativeType="submit" :disabled="settingsSaving || !settingsForm.baseUrl.trim() || !settingsForm.model.trim()">{{ settingsSaving ? '保存中…' : '保存连接' }}</Button>
          <Button size="small" @click="settingsOpen = false">返回创作</Button>
        </div>
      </form>
    </div>
    <template v-else>
      <div class="mode-switch" role="tablist" aria-label="创作模式">
        <button type="button" role="tab" :aria-selected="mode === 'create'" :class="{ active: mode === 'create' }" @click="setMode('create')"><i-icon-park-outline:add-text />新建 PPT</button>
        <button type="button" role="tab" :aria-selected="mode === 'edit'" :class="{ active: mode === 'edit' }" @click="setMode('edit')"><i-icon-park-outline:edit />修改当前</button>
      </div>
      <div class="workspace-body">
        <div v-if="mode === 'create'" class="creation-options">
          <label>页数<select v-model.number="slideCount" :disabled="running"><option v-for="count in [4, 6, 8, 10, 12]" :key="count" :value="count">{{ count }} 页</option></select></label>
          <label>风格<select v-model="designStyle" :disabled="running"><option value="简洁教学">简洁教学</option><option value="课堂互动">课堂互动</option><option value="学术汇报">学术汇报</option></select></label>
        </div>
        <div v-else class="scope-control" role="group" aria-label="修改范围">
          <button type="button" :class="{ active: scope === 'slide' }" :disabled="running" @click="scope = 'slide'"><i-icon-park-outline:slide />当前页 · {{ slideIndex + 1 }}</button>
          <button type="button" :class="{ active: scope === 'selection' }" :disabled="running" @click="scope = 'selection'"><i-icon-park-outline:full-selection />选中元素 · {{ activeElementIdList.length }}</button>
        </div>
        <div class="request-block">
          <label class="input-label" for="ai-instruction">{{ mode === 'create' ? '演示主题与要求' : '希望怎样修改' }}</label>
          <textarea id="ai-instruction" v-model="instruction" :disabled="running" :placeholder="mode === 'create' ? '例如：为五年级设计《认识人工智能》课件，包含观察、讨论和课堂练习' : '例如：精简文字，改成左右布局，突出本页的核心结论'" @keydown.ctrl.enter="generate()"></textarea>
          <p v-if="mode === 'edit' && scope === 'selection' && !activeElementIdList.length" class="scope-hint">请先在画布中选择要修改的元素。</p>
          <div class="generate-row">
            <span class="request-meta">{{ mode === 'create' ? '独立文稿，保留原稿' : '先预览，再一次撤销或重做' }}</span>
            <Button v-if="running" size="small" @click="cancelGeneration()"><i-icon-park-outline:close />停止</Button>
            <Button v-else type="primary" size="small" :disabled="!instruction.trim() || (mode === 'edit' && scope === 'selection' && !activeElementIdList.length)" @click="generate()"><i-icon-park-outline:magic />{{ preview ? '重新生成' : '生成草稿' }}</Button>
          </div>
        </div>
        <div v-if="running" class="generation-state" role="status"><i-icon-park-outline:loading class="loading-icon" /><div><strong>正在生成结构化草稿</strong><p>完成前不会改变当前文稿。</p></div></div>
        <p v-if="notice" class="notice" role="status">{{ notice }}</p>
        <p v-if="error" class="error generation-error" role="alert">{{ error }}</p>
        <div v-if="preview" class="draft-result">
          <div class="result-heading"><strong>{{ mode === 'create' ? `${previewSlides.length} 页新文稿` : `${changedPreviewCount} 页有修改` }}</strong><span>{{ preview.draft.summary }}</span></div>
          <div class="slide-strip" role="list" aria-label="草稿页面">
            <button v-for="(slide, index) in previewSlides" :key="slide.id" type="button" role="listitem" class="slide-choice" :class="{ active: previewSlideId === slide.id }" :aria-label="`预览第 ${index + 1} 页`" :aria-pressed="previewSlideId === slide.id" @click="selectPreviewSlide(slide.id)">
              <span class="slide-thumb"><img v-if="previews[slide.id]?.candidate" :src="previews[slide.id].candidate" alt=""><i-icon-park-outline:loading v-else class="loading-icon" /><i v-if="previews[slide.id]?.issues.length" class="issue-dot"></i></span>
              <span>{{ index + 1 }}<small v-if="slide.status !== 'unchanged'">{{ slide.status === 'added' ? '新增' : '修改' }}</small></span>
            </button>
          </div>
          <div class="preview-heading">
            <span>第 {{ previewPageNumber }} 页</span>
            <div v-if="preview.original" class="comparison-switch" role="group" aria-label="预览版本">
              <button type="button" :class="{ active: comparison === 'candidate' }" @click="comparison = 'candidate'">新稿</button>
              <button type="button" :class="{ active: comparison === 'original' }" :disabled="!activePreview?.original" @click="comparison = 'original'">原稿</button>
            </div>
          </div>
          <div class="draft-image-wrap">
            <img v-if="activeImage" class="draft-image" :src="activeImage" :alt="`第 ${previewPageNumber} 页${comparison === 'original' ? '原稿' : 'AI 新稿'}预览`">
            <div v-else class="preview-loading"><i-icon-park-outline:loading class="loading-icon" />正在渲染</div>
          </div>
          <p v-if="previewLoading" class="preview-progress" role="status">正在检查页面 {{ renderedPreviewCount }} / {{ previewSlides.length }}</p>
          <div v-if="activePreview?.issues.length" class="preview-issues" role="alert">{{ activePreview.issues.join('；') }}</div>
          <div v-if="activePreview?.warnings.length" class="preview-warnings">{{ activePreview.warnings.join('；') }}</div>
          <div class="apply-actions">
            <Button type="primary" :disabled="!canApply" @click="apply()"><i-icon-park-outline:check />{{ applying ? '应用中…' : applied ? '已应用' : mode === 'create' ? '创建新文稿' : '应用修改' }}</Button>
            <Button :disabled="applying || running" @click="discard()">放弃草稿</Button>
          </div>
          <p v-if="blockingIssueCount" class="apply-blocked">请先重新生成，解决 {{ blockingIssueCount }} 处页面问题。</p>
          <p v-if="applied" class="applied-state" role="status">已应用，可继续编辑、保存或撤销。</p>
        </div>
        <div v-if="!preview && !running" class="empty-workspace"><i-icon-park-outline:edit-two /><p>{{ mode === 'create' ? '从一个主题开始。' : '描述想看到的变化。' }}</p></div>
      </div>
      <footer class="workspace-footer" :class="{ ready: settings?.configured }"><span class="status-dot"></span><span>{{ settings?.configured ? `${settings.model} · 本机配置` : '尚未配置模型' }}</span><button type="button" @click="settingsOpen = true">{{ settings?.configured ? '设置' : '去设置' }}</button></footer>
    </template>
  </section>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import { applyAiPreview, createAiEditContext, describeAiPreviewSlides, prepareAiPreview, renderAiSlidePreview, requestAiDraft, type AiPreview } from '@/agent/ai'
import Button from '@/components/Button.vue'

interface AiSettings {
  configured: boolean
  baseUrl: string
  model: string
  keyConfigured: boolean
  maskedKey: string
}
interface PreviewRecord {
  candidate?: string
  original?: string
  issues: string[]
  warnings: string[]
}

const mainStore = useMainStore()
const slidesStore = useSlidesStore()
const { activeElementIdList } = storeToRefs(mainStore)
const { slideIndex } = storeToRefs(slidesStore)
const mode = ref<'create' | 'edit'>('create')
const scope = ref<'slide' | 'selection'>('slide')
const instruction = ref('')
const slideCount = ref(6)
const designStyle = ref('简洁教学')
const running = ref(false)
const applying = ref(false)
const error = ref('')
const notice = ref('')
const preview = ref<AiPreview | null>(null)
const previews = ref<Record<string, PreviewRecord>>({})
const previewSlideId = ref('')
const previewLoading = ref(false)
const comparison = ref<'candidate' | 'original'>('candidate')
const applied = ref(false)
const settingsOpen = ref(false)
const settingsSaving = ref(false)
const settingsError = ref('')
const settings = ref<AiSettings | null>(null)
const settingsForm = reactive({ baseUrl: '', model: '', apiKey: '' })
let previewVersion = 0
let requestController: AbortController | null = null

const errorMessages: Record<string, string> = {
  ai_not_configured: '请先配置模型接口和名称',
  ai_authentication_failed: '模型鉴权失败，请检查 API Key',
  ai_rate_limited: '模型请求过于频繁，请稍后重试',
  ai_timeout: '模型响应超时，请重试或缩小修改范围',
  ai_service_unavailable: '暂时无法连接模型，请检查接口地址和服务状态',
  ai_invalid_response: '模型未返回有效的结构化草稿，请重试',
  ai_context_too_large: '当前内容过大，请缩小修改范围',
}
const friendlyError = (cause: unknown) => {
  const value = cause instanceof Error ? cause.message : String(cause)
  return errorMessages[value] || value || '生成失败，请稍后重试'
}
const previewSlides = computed(() => preview.value ? describeAiPreviewSlides(preview.value.original, preview.value.candidate) : [])
const changedPreviewCount = computed(() => previewSlides.value.filter(slide => slide.status !== 'unchanged').length)
const renderedPreviewCount = computed(() => previewSlides.value.filter(slide => previews.value[slide.id]?.candidate).length)
const previewPageNumber = computed(() => previewSlides.value.findIndex(slide => slide.id === previewSlideId.value) + 1)
const activePreview = computed(() => previews.value[previewSlideId.value])
const activeImage = computed(() => activePreview.value?.[comparison.value])
const blockingIssueCount = computed(() => Object.values(previews.value).reduce((count, item) => count + item.issues.length, 0))
const canApply = computed(() => Boolean(preview.value && !running.value && !applying.value && !previewLoading.value && !applied.value && !blockingIssueCount.value && previewSlides.value.every(slide => previews.value[slide.id]?.candidate)))

const loadSettings = async () => {
  try {
    const response = await fetch('/api/ai/settings')
    if (!response.ok) throw new Error('local_ai_unavailable')
    const result = await response.json()
    settings.value = result.settings
    settingsForm.baseUrl = result.settings.baseUrl
    settingsForm.model = result.settings.model
  }
  catch {
    settings.value = null
  }
}

const saveSettings = async () => {
  settingsSaving.value = true
  settingsError.value = ''
  try {
    const response = await fetch('/api/ai/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settingsForm) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error)
    settings.value = result.settings
    settingsForm.apiKey = ''
    settingsOpen.value = false
  }
  catch (cause) {
    settingsError.value = cause instanceof Error && cause.message === 'invalid_ai_base_url' ? '接口须为 HTTPS；本机测试可使用 127.0.0.1 HTTP 地址' : '连接配置保存失败，请检查接口地址与模型名称'
  }
  finally {
    settingsSaving.value = false
  }
}

const clearPreview = () => {
  previewVersion++
  preview.value = null
  previews.value = {}
  previewSlideId.value = ''
  previewLoading.value = false
  comparison.value = 'candidate'
  applied.value = false
}
const setMode = (value: 'create' | 'edit') => {
  if (running.value || applying.value) return
  mode.value = value
  clearPreview()
  error.value = ''
  notice.value = ''
}
const selectPreviewSlide = (id: string) => {
  previewSlideId.value = id
  comparison.value = 'candidate'
}

const renderAllPreviews = async (next: AiPreview) => {
  const version = ++previewVersion
  previews.value = {}
  previewLoading.value = true
  let cursor = 0
  const renderNext = async () => {
    while (cursor < next.candidate.slides.length && version === previewVersion) {
      const slide = next.candidate.slides[cursor++]
      const candidate = await renderAiSlidePreview(next, slide.id)
      if (version !== previewVersion) return
      const original = next.original?.slides.some(item => item.id === slide.id) ? await renderAiSlidePreview(next, slide.id, 'original') : null
      if (version !== previewVersion) return
      previews.value[slide.id] = {
        candidate: candidate.image,
        original: original?.image,
        issues: [...candidate.issues, ...candidate.textOverflowElementIds.map(id => `文字溢出：${id}`)],
        warnings: candidate.overflowElementIds.map(id => `元素超出画布：${id}`),
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(2, next.candidate.slides.length) }, renderNext))
  }
  finally {
    if (version === previewVersion) previewLoading.value = false
  }
}

const generate = async () => {
  if (running.value || !instruction.value.trim()) return
  if (!settings.value?.configured) {
    settingsOpen.value = true
    return
  }
  requestController = new AbortController()
  running.value = true
  error.value = ''
  notice.value = ''
  applied.value = false
  try {
    const editContext = mode.value === 'edit' ? await createAiEditContext(scope.value) : null
    const context = editContext || {
      width: slidesStore.viewportSize,
      height: slidesStore.viewportSize * slidesStore.viewportRatio,
      theme: slidesStore.theme,
      requirements: { slideCount: slideCount.value, style: designStyle.value },
    }
    const draft = await requestAiDraft({ task: { action: mode.value, instruction: instruction.value.trim(), context } }, requestController.signal)
    const next = await prepareAiPreview(draft, editContext || undefined)
    preview.value = next
    previewSlideId.value = next.changedSlideIds[0] || next.candidate.slides[0]?.id || ''
    comparison.value = 'candidate'
    await renderAllPreviews(next)
  }
  catch (cause) {
    if (requestController.signal.aborted) notice.value = '已停止生成，原稿没有改变。'
    else error.value = friendlyError(cause)
  }
  finally {
    running.value = false
    requestController = null
  }
}
const cancelGeneration = () => requestController?.abort()
const apply = async () => {
  if (!preview.value || !canApply.value) return
  applying.value = true
  error.value = ''
  notice.value = ''
  try {
    await applyAiPreview(preview.value)
    applied.value = true
  }
  catch (cause) {
    error.value = friendlyError(cause)
  }
  finally {
    applying.value = false
  }
}
const discard = () => {
  clearPreview()
  error.value = ''
  notice.value = ''
}

onMounted(loadSettings)
onBeforeUnmount(() => {
  requestController?.abort()
  previewVersion++
})
</script>

<style lang="scss" scoped>
.ai-workspace { width: 360px; height: 100%; flex-shrink: 0; display: flex; flex-direction: column; border-left: 1px solid $borderColor; background: #fff; color: #303640; font-size: 12px; }
.workspace-header { height: 48px; flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; padding: 0 12px 0 16px; border-bottom: 1px solid #e8ebef; }
.heading, .header-actions { display: flex; align-items: center; }
.heading { gap: 8px; font-size: 14px; color: $themeColor; }
.header-actions { gap: 2px; }
.icon-button { width: 32px; height: 32px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: #667085; cursor: pointer; font-size: 17px; &:hover { background: #f1f3f6; color: #303640; } }
.mode-switch { display: grid; grid-template-columns: 1fr 1fr; flex-shrink: 0; margin: 14px 16px 0; padding: 3px; background: #f0f2f5; border-radius: 6px; button { display: flex; align-items: center; justify-content: center; gap: 6px; height: 32px; border: 0; border-radius: 4px; background: transparent; color: #667085; cursor: pointer; &.active { background: #fff; color: #303640; box-shadow: 0 1px 3px #20293814; } } }
.workspace-body { flex: 1; min-height: 0; padding: 16px; overflow: auto; scrollbar-color: #c7cdd6 transparent; scrollbar-width: thin; }
.creation-options { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 16px; label { color: #667085; } select { width: 100%; margin-top: 6px; } }
.scope-control { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px; button { display: flex; align-items: center; justify-content: center; gap: 5px; min-width: 0; height: 34px; padding: 0 6px; border: 1px solid #d7dce5; border-radius: 4px; background: #fff; color: #667085; cursor: pointer; white-space: nowrap; &.active { border-color: $themeColor; background: #fff8f3; color: $themeColor; } } }
select, .settings-panel input { box-sizing: border-box; border: 1px solid #d7dce5; border-radius: 4px; background: #fff; color: #303640; outline: none; &:focus { border-color: $themeColor; } }
select { height: 32px; padding: 0 6px; }
.input-label { display: block; margin-bottom: 8px; color: #475467; font-weight: 600; }
textarea { width: 100%; height: 116px; box-sizing: border-box; resize: vertical; min-height: 88px; max-height: 220px; padding: 10px; border: 1px solid #d7dce5; border-radius: 4px; outline: none; color: #303640; background: #fff; font: inherit; line-height: 1.7; caret-color: $themeColor; &::placeholder { color: #737b87; } &:focus { border-color: $themeColor; box-shadow: 0 0 0 2px #4169e10d; } }
.generate-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; }
.request-meta { color: #667085; font-size: 11px; line-height: 1.5; }
.scope-hint { margin: 7px 0 0; color: #9b5d12; line-height: 1.5; }
.generation-state { display: flex; gap: 10px; margin-top: 20px; padding: 14px 0; color: $themeColor; p { margin: 5px 0 0; color: #667085; font-size: 11px; } }
.loading-icon { animation: rotate 1.4s linear infinite; font-size: 18px; }
.draft-result { margin-top: 20px; padding-top: 16px; border-top: 1px solid #e8ebef; }
.result-heading { display: flex; flex-direction: column; gap: 6px; strong { font-size: 13px; } span { color: #667085; line-height: 1.6; } }
.slide-strip { display: flex; gap: 9px; margin: 14px -2px 16px; padding: 2px; overflow-x: auto; scrollbar-width: thin; }
.slide-choice { flex: 0 0 76px; padding: 0; border: 0; background: transparent; color: #667085; font-size: 10px; cursor: pointer; text-align: left; > span:last-child { display: flex; align-items: center; justify-content: space-between; margin-top: 4px; padding: 0 2px; } small { color: $themeColor; font-size: 10px; } }
.slide-thumb { position: relative; display: flex; align-items: center; justify-content: center; width: 76px; aspect-ratio: 16 / 9; overflow: hidden; box-sizing: border-box; border: 1px solid #d7dce5; border-radius: 3px; background: #f5f6f8; img { width: 100%; height: 100%; object-fit: contain; } }
.slide-choice.active .slide-thumb { border: 2px solid $themeColor; }
.issue-dot { position: absolute; top: 3px; right: 3px; width: 6px; height: 6px; border-radius: 50%; background: #b54708; }
.preview-heading { display: flex; align-items: center; justify-content: space-between; min-height: 26px; margin-bottom: 7px; color: #667085; }
.comparison-switch { display: flex; gap: 2px; button { height: 26px; padding: 0 10px; border: 1px solid transparent; border-radius: 3px; background: transparent; color: #667085; cursor: pointer; &.active { border-color: #d7dce5; background: #f5f6f8; color: #303640; } &:disabled { opacity: .45; cursor: default; } } }
.draft-image-wrap { aspect-ratio: 16 / 9; border: 1px solid #d7dce5; background: #f5f6f8; }
.draft-image { display: block; width: 100%; height: 100%; object-fit: contain; }
.preview-loading { height: 100%; display: flex; gap: 8px; align-items: center; justify-content: center; color: #667085; }
.preview-progress { margin: 7px 0 0; color: #667085; font-size: 11px; }
.preview-issues, .preview-warnings { margin-top: 8px; line-height: 1.6; overflow-wrap: anywhere; }
.preview-issues { color: #b42318; }
.preview-warnings { color: #935e10; }
.apply-actions { display: flex; gap: 8px; margin-top: 14px; .button { flex: 1; padding: 0 6px; letter-spacing: 0; } }
.apply-blocked { margin-bottom: 0; color: #b42318; line-height: 1.6; }
.applied-state { color: #277553; }
.empty-workspace { margin-top: 36px; text-align: center; color: #8992a0; font-size: 22px; p { margin: 10px 16px; font-size: 12px; line-height: 1.8; } }
.error { color: #b42318; line-height: 1.6; }
.notice { color: #667085; line-height: 1.6; }
.generation-error { padding: 10px; border: 1px solid #f0c8c3; border-radius: 4px; background: #fff8f7; }
.workspace-footer { display: flex; align-items: center; gap: 7px; min-height: 38px; padding: 0 16px; border-top: 1px solid #e8ebef; color: #667085; font-size: 11px; span:nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } button { margin-left: auto; padding: 4px 0 4px 8px; border: 0; background: transparent; color: $themeColor; cursor: pointer; } }
.status-dot { width: 6px; height: 6px; flex-shrink: 0; border-radius: 50%; background: #a1a9b5; }
.workspace-footer.ready .status-dot { background: #5276b9; }
.settings-panel { flex: 1; min-height: 0; padding: 20px 16px; overflow: auto; }
.section-heading { margin-bottom: 20px; font-size: 14px; font-weight: 600; }
.settings-panel label { display: block; margin: 15px 0 7px; color: #475467; }
.settings-panel input { width: 100%; height: 36px; padding: 0 9px; }
.settings-note { color: #667085; font-size: 11px; line-height: 1.7; }
.settings-actions { display: flex; gap: 8px; margin-top: 20px; }
button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible { outline: 2px solid #4169e166; outline-offset: 2px; }
button:disabled { cursor: default; }
@keyframes rotate { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .loading-icon { animation: none; } }
@media screen and (width <= 1200px) { .ai-workspace { width: 320px; } .workspace-body { padding: 14px; } .scope-control { gap: 6px; button { font-size: 11px; } } }
</style>
