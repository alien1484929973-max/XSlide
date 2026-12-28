import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { throttle } from 'lodash'
import { storeToRefs } from 'pinia'
import { useScreenStore, useSlidesStore } from '@/store'
import message from '@/utils/message'
import type { Slide, SlideTheme } from '@/types/slides'
import type { PlayerNavigation, PlayerState, PresentationPlayer } from 'xslide-presentation-player'

import { audienceChannel } from '@/configs/presentationPlayer'
import { findVisibleSlideIndex } from '@/utils/slide'

export type SyncMessage =
  | { type: 'NAVIGATE'; intent: PlayerNavigation }
  | { type: 'PLAYER_STATE'; slideIndex: number; stepIndex: number }
  | { type: 'REQUEST_STATE' }
  | { type: 'INIT_STATE'; slideIndex: number; animationIndex: number; theme: SlideTheme; slides: Slide[]; viewportSize: number; viewportRatio: number }
  | { type: 'REQUEST_WRITING_BOARD' }
  | { type: 'WRITING_BOARD_UPDATE'; dataURL: string; blackboard: boolean }
  | { type: 'WRITING_BOARD_CLOSE' }
  | { type: 'LASER_PEN_MOVE'; x: number; y: number }
  | { type: 'LASER_PEN_OFF' }
  | { type: 'EXIT' }

export default () => {
  const slidesStore = useSlidesStore()
  const { slides, slideIndex, viewportSize, viewportRatio } = storeToRefs(slidesStore)
  const isAudienceMode = new URLSearchParams(window.location.search).get('mode') === 'audience'

  const prevVisibleIndex = computed(() => findVisibleSlideIndex(slides.value, slideIndex.value, -1))
  const nextVisibleIndex = computed(() => findVisibleSlideIndex(slides.value, slideIndex.value, 1))
  const firstVisibleIndex = computed(() => findVisibleSlideIndex(slides.value, -1, 1))
  const lastVisibleIndex = computed(() => findVisibleSlideIndex(slides.value, slides.value.length, -1))
  const { stepIndex: animationIndex } = storeToRefs(useScreenStore())
  const dependencyPlayer = shallowRef<PresentationPlayer | null>(null)
  const autoPlayTimer = ref(0)
  const autoPlayInterval = ref(2500)
  const loopPlay = ref(false)

  let syncChannel: BroadcastChannel | null = null
  if (!isAudienceMode) {
    syncChannel = new BroadcastChannel(audienceChannel())
    syncChannel.onmessage = ({ data }: MessageEvent<SyncMessage>) => {
      if (data.type !== 'REQUEST_STATE') return
      syncChannel!.postMessage({
        type: 'INIT_STATE',
        slideIndex: slideIndex.value,
        animationIndex: animationIndex.value,
        viewportSize: viewportSize.value,
        viewportRatio: viewportRatio.value,
        theme: JSON.parse(JSON.stringify(slidesStore.theme)),
        slides: JSON.parse(JSON.stringify(slides.value.map(slide => ({
          ...slide, notes: undefined, remark: undefined,
        })))),
      } as SyncMessage)
    }
  }

  const broadcastNavigation = (intent: PlayerNavigation) => {
    syncChannel?.postMessage({ type: 'NAVIGATE', intent } satisfies SyncMessage)
  }

  const closeAutoPlay = () => {
    if (!autoPlayTimer.value) return
    clearInterval(autoPlayTimer.value)
    autoPlayTimer.value = 0
  }

  const syncPresentationPlayerState = (state: PlayerState) => {
    if (slideIndex.value !== state.slideIndex) slidesStore.updateSlideIndex(state.slideIndex)
    animationIndex.value = state.stepIndex
    if (!isAudienceMode) {
      syncChannel?.postMessage({
        type: 'PLAYER_STATE',
        slideIndex: state.slideIndex,
        stepIndex: state.stepIndex,
      } as SyncMessage)
    }
    if (!state.ended || isAudienceMode) return
    if (loopPlay.value && dependencyPlayer.value && firstVisibleIndex.value !== -1) {
      queueMicrotask(() => {
        const player = dependencyPlayer.value
        if (player?.state.ended && firstVisibleIndex.value >= 0) player.goTo(firstVisibleIndex.value)
      })
    }
    else closeAutoPlay()
  }

  const attachPresentationPlayer = (player: PresentationPlayer | null) => {
    dependencyPlayer.value = player
    if (!player) return
    if (player.state.slideIndex !== slideIndex.value || player.state.stepIndex !== animationIndex.value) {
      player.goToStep(slideIndex.value, animationIndex.value)
    }
  }

  watch(slideIndex, index => {
    if (dependencyPlayer.value && dependencyPlayer.value.state.slideIndex !== index) {
      dependencyPlayer.value.goTo(index)
    }
  })

  const atStart = (state: PlayerState) => state.slideIndex === firstVisibleIndex.value && state.stepIndex === 0

  const execPrev = async () => {
    const player = dependencyPlayer.value
    if (!player) return
    const before = player.state
    const state = await player.previous()
    if (atStart(before) && atStart(state)) message.success('已经是第一页了')
  }

  const execNext = async () => {
    const player = dependencyPlayer.value
    if (!player) return
    const state = await player.next()
    if (!state.ended) return
    if (!loopPlay.value) message.success('已经是最后一页了')
  }

  const autoPlay = () => {
    closeAutoPlay()
    message.success('开始自动放映')
    autoPlayTimer.value = window.setInterval(execNext, autoPlayInterval.value)
  }

  const setAutoPlayInterval = (interval: number) => {
    closeAutoPlay()
    autoPlayInterval.value = interval
    autoPlay()
  }

  const setLoopPlay = (loop: boolean) => {
    loopPlay.value = loop
  }

  const turnSlideToIndex = (index: number) => {
    const boundedIndex = Math.min(Math.max(index, 0), Math.max(0, slides.value.length - 1))
    if (dependencyPlayer.value) {
      const state = dependencyPlayer.value.goTo(boundedIndex)
      animationIndex.value = state.stepIndex
    }
    else {
      slidesStore.updateSlideIndex(boundedIndex)
      animationIndex.value = 0
    }
  }

  const navigationMenu = () => [
    { text: '上一页', subText: '↑ ←', index: prevVisibleIndex.value },
    { text: '下一页', subText: '↓ →', index: nextVisibleIndex.value },
    { text: '第一页', index: firstVisibleIndex.value },
    { text: '最后一页', index: lastVisibleIndex.value },
  ].map(({ index, ...item }) => ({
    ...item,
    disable: index < 0 || index === slideIndex.value,
    handler: () => {
      if (index >= 0) turnSlideToIndex(index)
    },
  }))

  const syncPresentationPlayerCursor = (index: number, step: number) => {
    const player = dependencyPlayer.value
    if (!player || (player.state.slideIndex === index && player.state.stepIndex === step)) return
    player.goToStep(index, step)
  }

  // Only the live channel plays effects. A late viewer seeks directly to the
  // snapshot and never replays previous actions or widget callbacks.
  const mirrorNavigation = (intent: PlayerNavigation) => {
    const player = dependencyPlayer.value
    if (!player) return
    syncPresentationPlayerCursor(intent.from.slideIndex, intent.from.stepIndex)
    if (intent.type === 'next') void player.next()
    else if (intent.type === 'previous') void player.previous()
    else if (intent.type === 'goTo') player.goTo(intent.slideIndex)
  }

  const laserPen = ref(false)
  const handleLaserMove = (event: MouseEvent) => {
    const slideElement = document.querySelector<HTMLElement>('.screen-slide-list .xslide-player-canvas')
    if (!slideElement) return
    const rect = slideElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    syncChannel?.postMessage({
      type: 'LASER_PEN_MOVE',
      x: (event.clientX - rect.left) / rect.width,
      y: (event.clientY - rect.top) / rect.height,
    } as SyncMessage)
  }
  const throttledHandleLaserMove = throttle(handleLaserMove, 30, { leading: true, trailing: true })

  watch(laserPen, active => {
    if (active) document.addEventListener('mousemove', throttledHandleLaserMove)
    else {
      document.removeEventListener('mousemove', throttledHandleLaserMove)
      syncChannel?.postMessage({ type: 'LASER_PEN_OFF' } as SyncMessage)
    }
  })

  onUnmounted(() => {
    closeAutoPlay()
    document.removeEventListener('mousemove', throttledHandleLaserMove)
    throttledHandleLaserMove.cancel()
    syncChannel?.close()
  })

  return {
    autoPlayTimer,
    autoPlayInterval,
    setAutoPlayInterval,
    autoPlay,
    closeAutoPlay,
    loopPlay,
    setLoopPlay,
    navigationMenu,
    turnSlideToIndex,
    execPrev,
    execNext,
    broadcastNavigation,
    mirrorNavigation,
    syncPresentationPlayerCursor,
    laserPen,
    attachPresentationPlayer,
    syncPresentationPlayerState,
  }
}
