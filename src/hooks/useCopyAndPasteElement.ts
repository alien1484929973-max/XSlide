import { storeToRefs } from 'pinia'
import { useMainStore, useSlidesStore } from '@/store'
import { copyText, readClipboard } from '@/utils/clipboard'
import { getCopiedGroupAnimations } from '@/utils/animation'
import { encrypt } from '@/utils/crypto'
import message from '@/utils/message'
import usePasteTextClipboardData from '@/hooks/usePasteTextClipboardData'
import useDeleteElement from './useDeleteElement'

export default () => {
  const mainStore = useMainStore()
  const { activeElementIdList, activeElementList, activeGroupElementId } = storeToRefs(mainStore)

  const { currentSlide } = storeToRefs(useSlidesStore())
  const { pasteTextClipboardData } = usePasteTextClipboardData()
  const { deleteElement } = useDeleteElement()

  // 将选中元素数据加密后复制到剪贴板
  const copyElement = async () => {
    if (!activeElementIdList.value.length) return false

    const member = activeElementList.value.find(el => el.id === activeGroupElementId.value)
    const elements = member ? [{ ...member }] : activeElementList.value
    if (member) delete elements[0].groupId
    const groupAnimations = getCopiedGroupAnimations(currentSlide.value, elements)
    const text = encrypt(JSON.stringify({
      type: 'elements',
      data: elements,
      sourceSlideId: currentSlide.value.id,
      ...(groupAnimations.length > 0 && { groupAnimations }),
    }))

    await copyText(text)
    mainStore.setEditorareaFocus(true)
    return true
  }

  // 将选中元素复制后删除（剪切）
  const cutElement = async () => {
    if (!await copyElement()) return
    deleteElement()
  }

  // 尝试将剪贴板元素数据解密后进行粘贴
  const pasteElement = () => {
    readClipboard().then(text => {
      pasteTextClipboardData(text)
    }).catch(err => message.warning(err))
  }

  // 将选中元素复制后立刻粘贴
  const quickCopyElement = async () => {
    if (!await copyElement()) return
    pasteElement()
  }

  return {
    copyElement,
    cutElement,
    pasteElement,
    quickCopyElement,
  }
}
