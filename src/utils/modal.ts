import { createVNode, render } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'

export type ModalType = 'info' | 'success' | 'error' | 'warning' | 'confirm'
export type ModalResult = 'confirm' | 'alternative' | 'cancel'

export interface ModalOptions {
  title?: string
  okText?: string
  closeOnEsc?: boolean
  onOk?: () => void
}

export interface ConfirmOptions extends ModalOptions {
  cancelText?: string
  onCancel?: () => void
}

const queue: (() => void)[] = []

const openModal = (type: ModalType, message: string, { onOk, onCancel, ...options }: ConfirmOptions & { alternativeText?: string } = {}) => {
  return new Promise<ModalResult>(resolve => {
    const show = () => {
      const container = document.createElement('div')
      const vm = createVNode(ModalDialog, {
        ...options,
        type,
        message,
        onFinish: (result: ModalResult) => {
          render(null, container)
          resolve(result)
          queue.shift()
          queue[0]?.()
        },
      })
      render(vm, container)
    }

    queue.push(show)
    if (queue.length === 1) show()
  }).then(result => {
    if (result === 'confirm') onOk?.()
    else if (result === 'cancel' && type === 'confirm') onCancel?.()
    return result
  })
}

const notice = (type: Exclude<ModalType, 'confirm'>) => async (message: string, options?: ModalOptions) => {
  await openModal(type, message, options)
}

const modal = {
  info: notice('info'),
  success: notice('success'),
  error: notice('error'),
  warning: notice('warning'),
  confirm: async (message: string, options?: ConfirmOptions) => (await openModal('confirm', message, options)) === 'confirm',
  choose: (message: string, options: ConfirmOptions & { alternativeText: string }) => openModal('confirm', message, options),
}

export default modal
