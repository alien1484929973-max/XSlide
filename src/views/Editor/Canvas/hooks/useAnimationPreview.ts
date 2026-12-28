import { nextTick, onScopeDispose, watch, type Ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import type { PPTElement } from '@/types/slides'
import { runElementAnimation, type ElementAnimationHandle } from '@/utils/elementAnimation'
import { formatAnimations } from '@/utils/animation'

export default (viewport: Ref<HTMLElement | null>, elements: Ref<PPTElement[]>) => {
  const mainStore = useMainStore()
  const { animationPreview, hiddenElementIdList, activeElementIdList, activeGroupElementId } = storeToRefs(mainStore)
  const { currentSlide, currentSlideAnimations, formatedAnimations, viewportSize, viewportRatio } = storeToRefs(useSlidesStore())

  const stopPreview = () => {
    if (animationPreview.value) mainStore.setAnimationPreview(null)
  }
  watch([currentSlide, () => currentSlide.value?.elements, hiddenElementIdList, activeElementIdList, activeGroupElementId], stopPreview, { flush: 'sync' })

  watch(animationPreview, async (request, _old, onCleanup) => {
    if (!request) return
    if (request.slideId !== currentSlide.value?.id) return stopPreview()

    const handles: ElementAnimationHandle[] = []
    const restore = () => {
      for (const handle of handles.splice(0)) handle.restore()
    }
    let cancelled = false
    onCleanup(() => {
      cancelled = true
      restore()
    })

    const ids = request.animationIds && new Set(request.animationIds)
    const steps = ids
      ? formatAnimations(currentSlideAnimations.value.filter(item => ids.has(item.id)))
      : formatedAnimations.value
    try {
      for (const step of steps) {
        await nextTick()
        if (cancelled) return
        for (const animation of step.animations) {
          const groupId = animation.target?.groupId
          if (groupId) {
            if (!elements.value.some(el => el.groupId === groupId && !hiddenElementIdList.value.includes(el.id))) continue
          }
          else if (hiddenElementIdList.value.includes(animation.elId)) continue
          // 直接使用画布已有的组合容器，避免复制有内部状态的组件。
          const selector = groupId
            ? `[data-group-id="${CSS.escape(groupId)}"]`
            : `#${CSS.escape(`editable-element-${animation.elId}`)} > [class^="editable-element-"]`
          const node = viewport.value?.querySelector<HTMLElement>(selector)
          if (!node) continue
          handles.push(runElementAnimation(node, animation, {
            viewportWidth: viewportSize.value,
            viewportHeight: viewportSize.value * viewportRatio.value,
          }))
        }
        await Promise.all(handles.map(handle => handle.finished))
        restore()
      }
    }
    finally {
      if (!cancelled) stopPreview()
    }
  }, { flush: 'sync' })

  onScopeDispose(stopPreview)
  return { stopPreview }
}
