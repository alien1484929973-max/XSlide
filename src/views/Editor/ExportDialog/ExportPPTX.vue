<template>
  <div class="export-pptx-dialog">
    <div class="thumbnails-view">
      <div class="thumbnails" ref="imageThumbnailsRef">
        <ThumbnailSlide 
          class="export-thumbnail" 
          v-for="slide in renderSlides" 
          :key="slide.id" 
          :slide="slide" 
          :size="1600" 
        />
      </div>
    </div>
    <div class="configs">
      <div class="row">
        <div class="title">导出范围：</div>
        <RadioGroup
          class="config-item"
          v-model:value="rangeType"
        >
          <RadioButton style="width: 33.33%;" value="all">全部</RadioButton>
          <RadioButton style="width: 33.33%;" value="current">当前页</RadioButton>
          <RadioButton style="width: 33.33%;" value="custom">自定义</RadioButton>
        </RadioGroup>
      </div>
      <div class="row">
        <div class="title">导出模式：</div>
        <RadioGroup
          class="config-item"
          v-model:value="exportMode"
        >
          <RadioButton v-if="originalPptx" style="flex: 1;" value="original">保留原版</RadioButton>
          <RadioButton style="flex: 1;" value="standard">标准版</RadioButton>
          <RadioButton style="flex: 1;" value="image">纯图版</RadioButton>
        </RadioGroup>
      </div>
      <div class="row" style="margin-bottom: 32px" v-if="rangeType === 'custom'">
        <div class="title" :data-range="`（${range[0]} ~ ${range[1]}）`">自定义范围：</div>
        <Slider
          class="config-item"
          range
          :min="1"
          :max="slides.length"
          :step="1"
          v-model:value="range"
        />
      </div>
      
      <div v-if="exportMode === 'original'" class="compatibility" :class="{ 'status-approximate': originalError }">
        <strong>{{ originalError ? '无法保留原版' : originalSummary }}</strong>
        <span v-if="originalError" role="alert">{{ originalError }}。可改用标准版，原文件不会被覆盖。</span>
        <span v-else>保留母版、动画、备注、隐藏内容和媒体。导出后可用 WPS 继续编辑。</span>
      </div>
      <template v-else-if="exportMode === 'standard'">
        <div class="row">
          <div class="title">忽略音频/视频：</div>
          <div class="config-item">
            <Switch v-model:value="ignoreMedia" v-tooltip="'导出时默认忽略音视频，若您的幻灯片中存在音视频元素，且希望将其导出到PPTX文件中，可选择关闭「忽略音视频」选项，但要注意这将会大幅增加导出用时。'" />
          </div>
        </div>
        <div class="row">
          <div class="title">覆盖默认母版：</div>
          <div class="config-item">
            <Switch v-model:value="masterOverwrite" />
          </div>
        </div>

        <div class="tip" v-if="!ignoreMedia">
          提示：1. 支持导出格式：avi、mp4、mov、wmv、mp3、wav；2. 跨域资源无法导出。
        </div>
        <div class="compatibility" :class="`status-${compatibility.status}`">
          <strong>{{ compatibilityLabel }}</strong>
          <span>精确 {{ compatibility.counts.exact }} · 近似 {{ compatibility.counts.approximate }} · 静态化 {{ compatibility.counts.flattened }} · 不支持 {{ compatibility.counts.unsupported }}</span>
          <details v-if="issuesByPage.length">
            <summary>查看 {{ issuesByPage.length }} 页的兼容性详情</summary>
            <ol>
              <li v-for="page in issuesByPage" :key="page.number">
                <strong>第 {{ page.number }} 页</strong>
                <div v-for="(message, index) in page.messages" :key="index">{{ message }}</div>
              </li>
            </ol>
          </details>
        </div>
      </template>
      <div class="tip" v-else>每页导出为一张图片，无法编辑对象、播放动画或恢复互动原稿。</div>
      <div v-if="exportMode === 'original' && originalPptx" class="tip">
        <label v-if="canRemember">
          <input type="checkbox" :checked="originalPptx.remembered" :disabled="remembering" @change="toggleOriginal" />
          保存文稿并在此浏览器保留原 PPTX 和导入快照
        </label>
        <div>{{ sourceHint || (originalPptx.remembered ? '已关联，保存后可在此浏览器继续原版编辑。' : '原版仅本次打开可用，关闭前请导出副本。') }}</div>
      </div>
    </div>
    <div class="btns">
      <Button class="btn export" type="primary" :disabled="remembering || (exportMode === 'original' && !!originalError)" @click="execExport()"><i-icon-park-outline:download /> 导出 PPTX</Button>
      <Button class="btn close" :disabled="remembering" @click="emit('close')">关闭</Button>
    </div>

    <FullscreenSpin :loading="exporting" tip="正在导出..." />
  </div>
</template>

<script lang="ts" setup>
import { computed, markRaw, ref, useTemplateRef, watch } from 'vue'
import { saveAs } from 'file-saver'
import { storeToRefs } from 'pinia'
import { isEmbedded } from '@/services/embedded'
import { forgetOriginal, rememberOriginal } from '@/services/originalLibrary'
import { isLocalEditor } from '@/configs/storage'
import { useDocumentsStore, useSlidesStore } from '@/store'
import { analyzePptxExportCompatibility, writeOriginalPptx } from '@xslide/presentation-core'
import { planOriginalPptx } from '@/utils/pptxOriginal'
import { serializePresentation } from '@/utils/presentation'
import useExport from '@/hooks/useExport'

import ThumbnailSlide from '@/views/components/ThumbnailSlide/index.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'
import Switch from '@/components/Switch.vue'
import Slider from '@/components/Slider.vue'
import Button from '@/components/Button.vue'
import RadioButton from '@/components/RadioButton.vue'
import RadioGroup from '@/components/RadioGroup.vue'

const emit = defineEmits<{
  (event: 'close'): void
}>()

const slidesStore = useSlidesStore()
const { slides, currentSlide, originalPptx } = storeToRefs(slidesStore)
const documents = useDocumentsStore()
const canRemember = isLocalEditor() || isEmbedded()
const remembering = ref(false)
const sourceHint = ref('')
const toggleOriginal = async (event: Event) => {
  const input = event.target as HTMLInputElement
  const source = originalPptx.value
  const id = documents.activeDocumentId
  const enabled = input.checked
  input.checked = !!source?.remembered
  if (!id || !source || remembering.value) return
  remembering.value = true
  sourceHint.value = ''
  try {
    if (enabled) {
      if (!await documents.saveNow() || documents.dirty) throw new Error('save')
      if (source !== originalPptx.value || id !== documents.activeDocumentId) return
      await rememberOriginal(id, source)
    }
    else await forgetOriginal(id)
    if (source === originalPptx.value) slidesStore.originalPptx = markRaw({ ...source, remembered: enabled })
  }
  catch {
    sourceHint.value = documents.error || '浏览器无法更新原件，请检查可用空间并单独导出 PPTX。'
  }
  finally {
    remembering.value = false
  }
}

const { exportPPTX, exportImagePPTX, exporting } = useExport()

const imageThumbnailsRef = useTemplateRef<HTMLElement>('imageThumbnailsRef')
const rangeType = ref<'all' | 'current' | 'custom'>('all')
const exportMode = ref<'original' | 'standard' | 'image'>(originalPptx.value ? 'original' : 'standard')
const range = ref<[number, number]>([1, slides.value.length])
const masterOverwrite = ref(true)
const ignoreMedia = ref(true)

const selectedSlides = computed(() => {
  if (rangeType.value === 'all') return slides.value
  if (rangeType.value === 'current') return [currentSlide.value]
  return slides.value.filter((item, index) => {
    const [min, max] = range.value
    return index >= min - 1 && index <= max - 1
  })
})

const renderSlides = computed(() => {
  if (exportMode.value !== 'image') return []
  return selectedSlides.value
})
const writeError = ref('')
const original = computed(() => {
  if (exportMode.value !== 'original' || !originalPptx.value) return null
  if (rangeType.value !== 'all') return { error: '保留原版需选择全部页面' }
  try {
    return { plan: planOriginalPptx(originalPptx.value, serializePresentation()) }
  }
  catch (error) {
    return { error: error instanceof Error ? error.message : '无法核对原始内容' }
  }
})
watch(original, () => {
  writeError.value = ''
})
const originalError = computed(() => writeError.value || original.value?.error)
const originalSummary = computed(() => {
  const plan = original.value?.plan
  if (!plan) return ''
  const moved = plan.order.some((page, i) => page !== i)
  if (!moved && !plan.changes.length) return '内容未变，直接导出原文件'
  return [moved && '调整页序', plan.changes.length && '更新 ' + plan.changes.length + ' 页'].filter(Boolean).join('，')
})
const compatibility = computed(() => analyzePptxExportCompatibility(selectedSlides.value))
const issuesByPage = computed(() => {
  const pageNumbers = new Map(slides.value.map((slide, i) => [slide.id, i + 1]))
  const grouped = new Map<string, string[]>()
  for (const issue of compatibility.value.issues) {
    const messages = grouped.get(issue.slideId)
    if (messages) messages.push(issue.message)
    else grouped.set(issue.slideId, [issue.message])
  }
  return Array.from(grouped, ([id, messages]) => ({ number: pageNumbers.get(id), messages }))
})
const compatibilityLabel = computed(() => ({
  exact: '未发现已知的导出差异',
  approximate: '包含近似效果',
  flattened: '包含静态化内容',
  unsupported: '包含无法导出的动画',
}[compatibility.value.status]))

const execExport = async () => {
  if (exporting.value) return
  if (exportMode.value === 'original') {
    const source = originalPptx.value
    const plan = original.value?.plan
    if (!source || !plan || originalError.value) return
    exporting.value = true
    try {
      const modified = plan.changes.length || plan.order.some((page, i) => page !== i)
      const output = modified
        ? new Blob([await writeOriginalPptx(await source.file.arrayBuffer(), plan)], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
        : source.file
      saveAs(output, source.file.name.replace(/\.pptx$/i, '') + ' - XSlide.pptx')
    }
    catch (error) {
      writeError.value = error instanceof Error ? error.message : '无法写回原文件'
    }
    finally {
      exporting.value = false
    }
    return
  }
  if (exportMode.value === 'standard') {
    exportPPTX(selectedSlides.value, masterOverwrite.value, ignoreMedia.value)
  } 
  else {
    const slideRefs = imageThumbnailsRef.value!.querySelectorAll('.export-thumbnail')
    exportImagePPTX(slideRefs, selectedSlides.value)
  }
}
</script>

<style lang="scss" scoped>
.export-pptx-dialog {
  height: 100%;
  display: flex;
  justify-content: center;
  align-items: center;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}
.thumbnails-view {
  @include absolute-0();

  &::after {
    content: '';
    background-color: #fff;
    @include absolute-0();
  }
}
.configs {
  width: 350px;
  height: calc(100% - 80px);
  display: flex;
  flex-direction: column;
  justify-content: center;
  z-index: 1;

  .row {
    display: flex;
    justify-content: center;
    align-items: center;
    margin-bottom: 18px;
  }

  .title {
    width: 100px;
    position: relative;

    &::after {
      content: attr(data-range);
      position: absolute;
      top: 20px;
      left: 0;
    }
  }
  .config-item {
    flex: 1;
  }

  .tip {
    font-size: 12px;
    color: #64748b;
    line-height: 1.8;
    margin-top: 10px;
  }

  .compatibility {
    display: grid;
    gap: 4px;
    padding: 9px 10px;
    border-left: 3px solid #22c55e;
    background: #f8fafc;
    font-size: 12px;
    max-height: 132px;
    overflow: auto;
    line-height: 1.5;
    summary { cursor: pointer; color: $themeColor; }
    ol { margin: 6px 0 0; padding: 0; list-style: none; }
    li + li { margin-top: 8px; }

    span, small { color: #64748b; }
    &.status-approximate { border-color: #f59e0b; }
    &.status-flattened, &.status-unsupported { border-color: #ef4444; }
  }
}
.btns {
  width: 300px;
  height: 80px;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 1;

  .export {
    flex: 1;
  }
  .close {
    width: 100px;
    margin-left: 10px;
  }
}
</style>
