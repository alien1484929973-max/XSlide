import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import type { PPTElement } from '@/types/slides'
import { animationsForElements, ungroupSingleMembers } from '@/utils/animation'
import useHistorySnapshot from '@/hooks/useHistorySnapshot'

export default () => {
  const mainStore = useMainStore()
  const slidesStore = useSlidesStore()
  const { activeElementIdList, activeGroupElementId } = storeToRefs(mainStore)
  const { currentSlide } = storeToRefs(slidesStore)

  const { addHistorySnapshot } = useHistorySnapshot()

  const updateRemainingElements = (remaining: PPTElement[]) => {
    const elements = ungroupSingleMembers(remaining)
    slidesStore.updateSlide({ elements, ...animationsForElements(currentSlide.value, elements) })
    addHistorySnapshot()
  }

  // 删除全部选中元素
  // 组合元素成员中，存在被选中可独立操作的元素时，优先删除该元素。否则默认删除所有被选中的元素
  const deleteElement = () => {
    if (!activeElementIdList.value.length) return

    let newElementList: PPTElement[] = []
    if (activeGroupElementId.value) {
      newElementList = currentSlide.value.elements.filter(el => el.id !== activeGroupElementId.value)
    }
    else {
      newElementList = currentSlide.value.elements.filter(el => !activeElementIdList.value.includes(el.id))
    }

    mainStore.setActiveGroupElementId('')
    mainStore.setActiveElementIdList([])
    updateRemainingElements(newElementList)
  }

  // 空文本失焦时自行删除，同样清理失去目标的组动画。
  const deleteAnimatedMember = (id: string) => {
    const slide = currentSlide.value
    if (!slide.elements.some(el => el.id === id)) return
    updateRemainingElements(slide.elements.filter(el => el.id !== id))
  }

  // 删除页面内全部元素(无论是否选中)
  const deleteAllElements = () => {
    if (!currentSlide.value.elements.length) return
    mainStore.setActiveGroupElementId('')
    mainStore.setActiveElementIdList([])
    slidesStore.updateSlide({ elements: [], animations: [], animationTimeline: undefined })
    addHistorySnapshot()
  }

  return {
    deleteElement,
    deleteAllElements,
    deleteAnimatedMember,
  }
}
