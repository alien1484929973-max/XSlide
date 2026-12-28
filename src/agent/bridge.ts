import DOMPurify from 'dompurify'
import { nextTick } from 'vue'
import { useDocumentsStore, useSlidesStore, useSnapshotStore, useMainStore, useScreenStore } from '@/store'
import { serializePresentation, migratePresentation } from '@/utils/presentation'
import { hasPendingMediaUploads } from '@/services/media'
import { AgentEditError, AGENT_OPERATION_NAMES, applyAgentOperations, sanitizeAgentDocument } from './operations'
import { renderAgentPreview } from './preview'
import type { PresentationContent } from '@/types/cloud'

type Params = Record<string, unknown>
interface EditorCommand {
  requestId: string
  command: string
  params: Params
  expiresAt: number
}

export const isLocalEditor = () => document.querySelector('meta[name="pptist-mode"]')?.getAttribute('content') === 'local'
const sanitizeHtml = (html: string) => DOMPurify.sanitize(html, {
  ALLOWED_TAGS: ['p', 'span', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sup', 'sub', 'ul', 'ol', 'li', 'div', 'a'],
  ALLOWED_ATTR: ['style', 'href', 'target', 'rel'],
  FORBID_ATTR: ['src', 'srcset'],
})
const baseJson = (content: PresentationContent) => JSON.stringify({ ...content, lastSlideIndex: undefined })
const fingerprint = async (content: PresentationContent) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(baseJson(content)))
  return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join('')
}

const schema = {
  protocolVersion: 1,
  coordinates: 'Native document coordinates. Default canvas 1000 × 562.5. Slide indexes are zero based.',
  commands: ['schema', 'state', 'apply', 'document.create', 'document.open', 'document.save', 'history.undo', 'history.redo', 'slide.goto', 'preview'],
  operations: AGENT_OPERATION_NAMES,
  apply: { documentId: 'from state', baseFingerprint: 'from state; required', operations: '1–200 typed operations', dryRun: 'optional boolean; validates without changing content' },
  preview: { slideIndex: 'optional zero-based index', stepIndex: 'optional completed animation steps; default final state', width: '320–2048; default 1600' },
  example: [
    { type: 'element.add', slideId: '<slide id>', element: { type: 'text', left: 80, top: 70, width: 840, height: 90, content: '<p style="font-size:48px">标题</p>' } },
    { type: 'element.update', slideId: '<slide id>', elementId: '<image id>', props: { left: 120, top: 200, width: 500, height: 280, rotate: 8, filters: { saturate: '120%' } } },
  ],
  notes: [
    'Use media.upload before inserting images. Use the returned absolute publicUrl.',
    'Element updates preserve id, type, source and morphKey. Removal with dangling references is rejected.',
    'Operations commit atomically as one Undo step. dryRun returns the candidate JSON.',
    'document.create accepts title and optional full versioned content; it creates and opens a separate stored document.',
    'Save the current document before document.create or document.open when state.dirty is true.',
    'Element props use the native PPTist types in src/types/slides.ts; nested objects are replaced as a whole.',
  ],
}

const editorState = async () => {
  const documents = useDocumentsStore()
  const snapshots = useSnapshotStore()
  const content = serializePresentation()
  return {
    documentId: documents.activeDocumentId, revision: documents.activeRevision,
    baseFingerprint: await fingerprint(content), dirty: documents.dirty,
    saveStatus: documents.saveStatus, slideIndex: content.lastSlideIndex,
    canUndo: snapshots.canUndo, canRedo: snapshots.canRedo,
    history: { cursor: snapshots.snapshotCursor, length: snapshots.snapshotLength },
    content,
  }
}

const execute = async (command: EditorCommand) => {
  const documents = useDocumentsStore()
  const slides = useSlidesStore()
  const snapshots = useSnapshotStore()
  if (documents.authStatus !== 'authenticated' || documents.loading || !documents.activeDocumentId) throw new AgentEditError('editor_not_ready')
  if (Date.now() >= command.expiresAt) throw new AgentEditError('command_expired')
  const params = command.params || {}
  const assertEditable = () => {
    if (documents.loading || documents.saveStatus === 'saving' || hasPendingMediaUploads()) throw new AgentEditError('editor_busy')
    if (useScreenStore().screening) throw new AgentEditError('exit_slideshow_before_editing')
  }
  switch (command.command) {
    case 'schema': return schema
    case 'state': return editorState()
    case 'preview': return renderAgentPreview(serializePresentation(), params)
    case 'apply': {
      assertEditable()
      const original = serializePresentation()
      const originalJson = baseJson(original)
      if (params.documentId !== documents.activeDocumentId || params.baseFingerprint !== await fingerprint(original)) throw new AgentEditError('stale_document', 'Read state again before editing')
      const documentId = documents.activeDocumentId
      const guard = () => {
        assertEditable()
        if (Date.now() >= command.expiresAt) throw new AgentEditError('command_expired')
        if (documents.activeDocumentId !== documentId || baseJson(serializePresentation()) !== originalJson) throw new AgentEditError('stale_document')
      }
      const result = applyAgentOperations(original, params.operations, sanitizeHtml)
      if (params.dryRun === true) return { dryRun: true, created: result.created, content: result.content }
      guard()
      await snapshots.commitSlidesTransaction(result.content.slides, guard, async () => {
        await nextTick()
        await new Promise<void>(done => {
          const timeout = setTimeout(done, 120)
          requestAnimationFrame(() => requestAnimationFrame(() => {
            clearTimeout(timeout)
            done()
          }))
        })
      })
      await nextTick()
      return { ...(await editorState()), created: result.created }
    }
    case 'document.create': {
      assertEditable()
      if (documents.dirty) throw new AgentEditError('save_current_document_before_switching')
      const content = params.content === undefined ? undefined : migratePresentation(sanitizeAgentDocument(params.content, sanitizeHtml))
      const title = String(params.title || content?.title || '未命名演示文稿')
      if (!await documents.createDocument(title, content)) throw new AgentEditError('document_create_failed', documents.error)
      return editorState()
    }
    case 'document.open': {
      assertEditable()
      if (documents.dirty) throw new AgentEditError('save_current_document_before_switching')
      if (!await documents.openDocument(String(params.documentId || ''))) throw new AgentEditError('document_open_failed', documents.error)
      return editorState()
    }
    case 'document.save': {
      if (!await documents.saveNow()) throw new AgentEditError('document_save_failed', documents.error)
      return editorState()
    }
    case 'history.undo':
    case 'history.redo': {
      assertEditable()
      if (command.command === 'history.undo') {
        // Flush any unsnapshotted human edit before undoing.
        await snapshots.addSnapshot()
        await snapshots.unDo()
      }
      else await snapshots.reDo()
      await nextTick()
      return editorState()
    }
    case 'slide.goto': {
      const index = params.slideIndex
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= slides.slides.length) throw new AgentEditError('invalid_slide_index')
      slides.updateSlideIndex(index as number)
      useMainStore().setActiveElementIdList([])
      await nextTick()
      return editorState()
    }
    default: throw new AgentEditError('unknown_agent_command')
  }
}

export const startLocalAgent = async () => {
  if (!isLocalEditor()) return () => undefined
  const bootstrap = await fetch('/api/agent/bootstrap')
  if (!bootstrap.ok) return () => undefined
  const editorId = crypto.randomUUID()
  const controller = new AbortController()
  const signal = controller.signal
  let waiting: (() => void) | undefined
  const run = async () => {
    while (!signal.aborted) {
      try {
        const poll = await fetch(`/api/agent/editor/poll?editorId=${editorId}`, { signal })
        if (!poll.ok) throw new Error('agent_poll_failed')
        const { command } = await poll.json() as { command: EditorCommand | null }
        if (!command) continue
        let response: Record<string, unknown>
        try {
          response = { ok: true, result: await execute(command) }
        }
        catch (error) {
          response = { ok: false, error: error instanceof AgentEditError ? error.code : 'agent_command_failed', message: error instanceof Error ? error.message : String(error) }
        }
        // Retry delivery of the same result; never execute a dispatched mutation twice.
        let delivered = false
        while (!delivered && !signal.aborted) {
          try {
            const sent = await fetch('/api/agent/editor/result', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ editorId, requestId: command.requestId, response }), signal,
            })
            if (!sent.ok) throw new Error('agent_result_failed')
            delivered = true
          }
          catch {
            if (!signal.aborted) {
              await new Promise<void>(done => {
                waiting = done
                setTimeout(done, 1500)
              })
            }
          }
        }
      }
      catch {
        if (!signal.aborted) {
          await new Promise<void>(done => {
            waiting = done
            setTimeout(done, 1500)
          })
        }
      }
    }
  }
  void run()
  return () => {
    controller.abort()
    waiting?.()
  }
}
