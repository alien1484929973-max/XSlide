<template>
  <div class="connection-error" v-if="embeddedError" role="alert">{{ embeddedError }}</div>
  <LoginView v-else-if="!embedded && !isAudienceMode && authStatus === 'unauthenticated'" />
  <template v-else-if="slides.length">
    <Screen v-if="screening" />
    <Editor v-else-if="_isPC" />
    <Mobile v-else />
  </template>
  <FullscreenSpin tip="正在加载文稿…" v-else loading :mask="false" />
</template>

<script lang="ts" setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { nanoid } from 'nanoid'
import { useScreenStore, useMainStore, useSlidesStore, useDocumentsStore } from '@/store'
import { LOCALSTORAGE_KEY_DISCARDED_DB, discardedSessionIds } from '@/configs/storage'
import { deleteDiscardedDB } from '@/utils/database'
import { isPC } from '@/utils/common'
import { startLocalAgent } from '@/agent/bridge'

import { connectEditor, isEmbedded, notifyUnsaved } from '@/services/embedded'
import Editor from './views/Editor/index.vue'
import Screen from './views/Screen/index.vue'
import Mobile from './views/Mobile/index.vue'
import LoginView from './views/Cloud/LoginView.vue'
import FullscreenSpin from '@/components/FullscreenSpin.vue'

const _isPC = isPC()

const mainStore = useMainStore()
const slidesStore = useSlidesStore()
const screenStore = useScreenStore()
const documentsStore = useDocumentsStore()
const { databaseId } = storeToRefs(mainStore)
const { slides } = storeToRefs(slidesStore)
const { screening } = storeToRefs(screenStore)
const { authStatus, dirty, saveStatus } = storeToRefs(documentsStore)

const embeddedError = ref('')
const embedded = isEmbedded()
if (embedded) {
  watch(() => dirty.value || saveStatus.value === 'saving', notifyUnsaved, { flush: 'sync' })
}
const isAudienceMode = new URLSearchParams(window.location.search).get('mode') === 'audience'
let stopLocalAgent: (() => void) | undefined

onMounted(async () => {
  if (isAudienceMode) {
    slidesStore.setSlides([{
      id: nanoid(10),
      elements: [],
    }])
    screenStore.setScreening(true)
  }
  else {
    try {
      if (embedded) await connectEditor()
      await deleteDiscardedDB()
      await documentsStore.initialize()
      if (embedded && !slides.value.length) throw new Error('无法打开教师文稿库，请返回插件页重试')
      if (!embedded) stopLocalAgent = await startLocalAgent().catch(() => undefined)
    }
    catch (error) {
      embeddedError.value = error instanceof Error ? error.message : '文稿加载失败'
    }
  }
})

onBeforeUnmount(() => stopLocalAgent?.())

window.addEventListener('beforeunload', event => {
  if (!isAudienceMode && (dirty.value || saveStatus.value === 'saving')) {
    event.preventDefault()
    event.returnValue = ''
  }
})

// 应用注销时向 localStorage 中记录下本次 indexedDB 的数据库ID，用于之后清除数据库
window.addEventListener('beforeunload', () => {
  localStorage.setItem(LOCALSTORAGE_KEY_DISCARDED_DB, JSON.stringify([...discardedSessionIds(), databaseId.value]))
})
</script>

<style lang="scss">
.connection-error { padding: 32px; text-align: center; }
#app {
  height: 100%;
}
</style>
