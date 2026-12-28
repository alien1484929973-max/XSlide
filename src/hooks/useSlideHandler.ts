import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { nanoid } from 'nanoid'
import { useMainStore, useSlidesStore, useSnapshotStore } from '@/store'
import type { Slide } from '@/types/slides'
import { copyText, readClipboard } from '@/utils/clipboard'
import { encrypt } from '@/utils/crypto'
import { KEYS } from '@/configs/hotkey'
import message from '@/utils/message'
import usePasteTextClipboardData from '@/hooks/usePasteTextClipboardData'
import useHistorySnapshot from '@/hooks/useHistorySnapshot'
import useAddSlidesOrElements from '@/hooks/useAddSlidesOrElements'

export default () => {
  const mainStore = useMainStore()
  const slidesStore = useSlidesStore()
  const { selectedSlidesIndex: _selectedSlidesIndex, activeElementIdList } = storeToRefs(mainStore)
  const { currentSlide, slides, theme, slideIndex } = storeToRefs(slidesStore)

  const selectedSlidesIndex = computed(() => new Set([..._selectedSlidesIndex.value, slideIndex.value]))
  const selectedSlides = computed(() => slides.value.filter((item, index) => selectedSlidesIndex.value.has(index)))
  const selectedSlidesId = computed(() => selectedSlides.value.map(item => item.id))

  const { pasteTextClipboardData } = usePasteTextClipboardData()
  const { addSlidesFromData } = useAddSlidesOrElements()
  const { addHistorySnapshot, flushHistorySnapshots } = useHistorySnapshot()

  // 重置幻灯片
  const resetSlides = () => {
    const emptySlide: Slide = {
      id: nanoid(10),
      elements: [],
      background: {
        type: 'solid',
        color: theme.value.backgroundColor,
      },
    }
    slidesStore.updateSlideIndex(0)
    mainStore.setActiveElementIdList([])
    slidesStore.setSlides([emptySlide])
    mainStore.updateSelectedSlidesIndex([])
    addHistorySnapshot()
  }

  /**
   * 移动页面焦点
   * @param command 移动页面焦点命令：上移、下移
   */
  const updateSlideIndex = (command: string) => {
    if (command === KEYS.UP && slideIndex.value > 0) {
      if (activeElementIdList.value.length) mainStore.setActiveElementIdList([])
      slidesStore.updateSlideIndex(slideIndex.value - 1)
    }
    else if (command === KEYS.DOWN && slideIndex.value < slides.value.length - 1) {
      if (activeElementIdList.value.length) mainStore.setActiveElementIdList([])
      slidesStore.updateSlideIndex(slideIndex.value + 1)
    }
  }

  // 将当前页面数据加密后复制到剪贴板
  const copySlide = () => {
    const text = encrypt(JSON.stringify({
      type: 'slides',
      data: selectedSlides.value,
    }))

    return copyText(text).then(() => {
      mainStore.setThumbnailsFocus(true)
      return true
    }).catch(() => {
      message.warning('无法复制幻灯片，请检查剪贴板权限')
      return false
    })
  }

  // 尝试将剪贴板页面数据解密后添加到下一页（粘贴）
  const pasteSlide = () => {
    readClipboard().then(text => {
      pasteTextClipboardData(text, { onlySlide: true })
    }).catch(err => message.warning(err))
  }

  // 创建一页空白页并添加到下一页
  const createSlide = () => {
    const emptySlide: Slide = {
      id: nanoid(10),
      elements: [],
      background: {
        type: 'solid',
        color: theme.value.backgroundColor,
      },
    }
    mainStore.setActiveElementIdList([])
    slidesStore.addSlide(emptySlide)
    addHistorySnapshot()
  }

  // 根据模板创建新页面
  const createSlideByTemplate = (slide: Slide) => {
    mainStore.setActiveElementIdList([])
    // Templates share animation/link remapping but get new widget and Morph identities.
    addSlidesFromData([JSON.parse(JSON.stringify(slide))], false)
  }

  // 将当前页复制一份到下一页
  const copyAndPasteSlide = () => {
    const slide = JSON.parse(JSON.stringify(currentSlide.value))
    addSlidesFromData([slide])
  }

  // 删除当前页，若将删除全部页面，则执行重置幻灯片操作
  const deleteSlide = (targetSlidesId = selectedSlidesId.value) => {
    const ids = new Set(targetSlidesId)
    if (!ids.size) return
    if (slides.value.every(slide => ids.has(slide.id))) return resetSlides()
    slidesStore.deleteSlide(targetSlidesId)

    mainStore.updateSelectedSlidesIndex([])

    addHistorySnapshot()
  }

  const allSelectedSlidesHidden = computed(() => selectedSlides.value.every(slide => slide.hidden))

  // 仅当选中的页面全部隐藏时取消隐藏，混合选择时统一隐藏。
  const toggleSlideHidden = () => {
    const hidden = !allSelectedSlidesHidden.value
    slidesStore.$patch({
      slides: slides.value.map((slide, index) =>
        selectedSlidesIndex.value.has(index) && slide.hidden !== hidden ? { ...slide, hidden } : slide),
    })
    addHistorySnapshot()
  }

  // 将当前页复制后删除（剪切）
  // 由于复制操作会导致多选状态消失，所以需要提前将需要删除的页面ID进行缓存
  const cutSlide = async () => {
    const selected = selectedSlides.value
    if (await copySlide() && selected.every(slide => slides.value.includes(slide))) {
      deleteSlide(selected.map(slide => slide.id))
    }
  }

  // 选中全部幻灯片
  const selectAllSlide = () => {
    const newSelectedSlidesIndex = Array.from(Array(slides.value.length), (item, index) => index)
    mainStore.setActiveElementIdList([])
    mainStore.updateSelectedSlidesIndex(newSelectedSlidesIndex)
  }

  // 拖拽调整幻灯片顺序同步数据
  const sortSlides = (newIndex: number, oldIndex: number, oldIndices = [oldIndex], newIndices = [newIndex]) => {
    const length = slides.value.length
    const movingIndices = new Set(oldIndices)
    if (!oldIndices.length || movingIndices.size !== oldIndices.length || oldIndices.length !== newIndices.length ||
        [...oldIndices, ...newIndices].some(i => !Number.isInteger(i) || i < 0 || i >= length)) return

    const insertIndex = Math.min(...newIndices)
    const moving: Slide[] = []
    const remaining: Slide[] = []
    // Reordering only changes section references. Keep slide contents intact.
    const _slides = slides.value.map(slide => ({ ...slide }))
    for (const [index, slide] of _slides.entries()) {
      if (movingIndices.has(index)) moving.push(slide)
      else remaining.push(slide)
    }
    if (moving.every((slide, i) => remaining.length === 0 || slides.value[insertIndex + i]?.id === slide.id)) return

    flushHistorySnapshots()
    const currentSlideId = currentSlide.value.id
    const previousSlideIndex = slideIndex.value
    // 移动节首页时，将节标记交给该节第一张未移动的页面；该节被移空则移除。
    for (let i = 0; i < _slides.length; i++) {
      const section = _slides[i].sectionTag
      if (!section || !movingIndices.has(i)) continue
      delete _slides[i].sectionTag
      for (let j = i + 1; j < _slides.length && !_slides[j].sectionTag; j++) {
        if (!movingIndices.has(j)) {
          _slides[j].sectionTag = section
          break
        }
      }
    }

    if (insertIndex === 0 && remaining[0]?.sectionTag) {
      moving[0].sectionTag = remaining[0].sectionTag
      delete remaining[0].sectionTag
    }
    remaining.splice(insertIndex, 0, ...moving)

    slidesStore.$patch({
      slides: remaining,
      slideIndex: oldIndices.length > 1 ? remaining.findIndex(slide => slide.id === currentSlideId) : insertIndex,
    })
    // 排序会改变页面索引，上一份快照需要保留排序前的索引。
    const snapshotStore = useSnapshotStore()
    snapshotStore.addSnapshot(previousSlideIndex)
  }

  const isEmptySlide = computed(() => {
    const first = slides.value[0]
    if (!first) return true
    if (slides.value.length > 1 || first.elements.length || first.hidden || first.remark || first.notes?.length || first.sectionTag) return false
    const background = first.background
    return !background || (background.type === 'solid' && background.color === theme.value.backgroundColor)
  })

  return {
    resetSlides,
    updateSlideIndex,
    copySlide,
    pasteSlide,
    createSlide,
    createSlideByTemplate,
    copyAndPasteSlide,
    deleteSlide,
    allSelectedSlidesHidden,
    toggleSlideHidden,
    cutSlide,
    selectAllSlide,
    sortSlides,
    isEmptySlide,
  }
}
