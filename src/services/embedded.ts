import type { PresentationContent } from '@/types/cloud'

const hosts = new Set(['https://tea.kjxs.site', 'http://127.0.0.1:5174', 'http://localhost:5174', 'http://127.0.0.1:5551', 'http://localhost:5551'])
export const isEmbedded = () => typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('embed') === 'xclass'

// Only the Windows host supplies this value in the packaged editor's HTML.
// Never infer the authorized teacher from a URL parameter or an incoming message.
export const acceptsTeacher = (origin: string) => {
  if (window.location.origin !== 'https://xslide.localhost') return hosts.has(origin)
  const parent = document.querySelector<HTMLMetaElement>('meta[name="xslide-teacher-origin"]')?.content
  return origin.startsWith('https://') && origin === parent
}

export interface DocumentCommand {
  action: 'list' | 'get' | 'create' | 'save' | 'rename' | 'duplicate' | 'delete'
  id?: string
  revision?: number
  title?: string
  content?: PresentationContent
}

type Response = { status: number; data: Record<string, unknown> }
let channel: MessagePort | undefined
let sequence = 0
const pending = new Map<number, (result: Response) => void>()

export const connectEditor = () => new Promise<void>((resolve, reject) => {
  const timeout = setTimeout(() => {
    window.removeEventListener('message', connect)
    reject(new Error('无法连接教师端，请从 XClass 打开课件'))
  }, 10000)
  function connect(event: MessageEvent) {
    if (window.parent === window || event.source !== window.parent || !acceptsTeacher(event.origin) ||
        event.data !== 'xslide:connect:1' || !event.ports[0]) return
    clearTimeout(timeout)
    window.removeEventListener('message', connect)
    channel = event.ports[0]
    channel.onmessage = ({ data }) => {
      const done = pending.get(data?.sequence)
      if (done) done(data)
    }
    channel.postMessage({ type: 'ready' })
    resolve()
  }
  window.addEventListener('message', connect)
})

export const notifyUnsaved = (dirty: boolean) => channel?.postMessage({ type: 'dirty', dirty })

export const requestDocument = (command: DocumentCommand) => new Promise<Response>(resolve => {
  const port = channel
  if (!port) return resolve({ status: 503, data: {} })
  const id = ++sequence
  const timeout = setTimeout(() => {
    pending.delete(id)
    resolve({ status: 504, data: {} })
  }, 65000)
  pending.set(id, result => {
    clearTimeout(timeout)
    pending.delete(id)
    resolve(result)
  })
  try {
    port.postMessage({ type: 'document', sequence: id, command })
  }
  catch {
    clearTimeout(timeout)
    pending.delete(id)
    resolve({ status: 503, data: {} })
  }
})
