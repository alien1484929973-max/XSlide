import { createHash, randomUUID } from 'node:crypto'
import { localError } from './local-documents.mjs'

export const AGENT_PROTOCOL_VERSION = 1
const COMMANDS = new Set(['schema', 'state', 'apply', 'document.create', 'document.open', 'document.save', 'history.undo', 'history.redo', 'slide.goto', 'preview'])

export const createAgentBridge = ({ commandTimeoutMs = 30_000, pollTimeoutMs = 20_000, editorTtlMs = 60_000 } = {}) => {
  const editors = new Map()
  const requests = new Map()
  const activeEditors = () => [...editors.values()].filter(editor => Date.now() - editor.seenAt < editorTtlMs)
  const publish = editor => {
    if (!editor.poll || !editor.queue.length) return
    const request = editor.queue.shift()
    request.status = 'dispatched'
    const poll = editor.poll
    editor.poll = undefined
    poll({ requestId: request.id, command: request.command, params: request.params, expiresAt: request.expiresAt })
  }
  const prune = () => {
    for (const [id, request] of requests) {
      if (Date.now() - request.createdAt > 10 * 60_000 && request.status !== 'queued' && request.status !== 'dispatched') requests.delete(id)
    }
    for (const [id, editor] of editors) {
      if (Date.now() - editor.seenAt > editorTtlMs && !editor.queue.length && !editor.poll) editors.delete(id)
    }
  }
  return {
    status() {
      prune()
      return { protocolVersion: AGENT_PROTOCOL_VERSION, editors: activeEditors().map(editor => ({ id: editor.id, lastSeenAt: new Date(editor.seenAt).toISOString() })) }
    },
    poll(editorId, signal) {
      if (typeof editorId !== 'string' || !/^[a-zA-Z0-9-]{10,80}$/.test(editorId)) throw localError('invalid_editor_id')
      prune()
      let editor = editors.get(editorId)
      if (!editor) {
        editor = { id: editorId, seenAt: Date.now(), queue: [] }
        editors.set(editorId, editor)
      }
      editor.seenAt = Date.now()
      editor.poll?.(null)
      return new Promise(resolve => {
        const finish = result => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          if (editor.poll === finish) editor.poll = undefined
          resolve(result)
        }
        const abort = () => {
          if (editor.poll === finish && !editor.queue.length) editors.delete(editorId)
          finish(null)
        }
        editor.poll = finish
        const timer = setTimeout(() => finish(null), pollTimeoutMs)
        signal?.addEventListener('abort', abort, { once: true })
        if (signal?.aborted) abort()
        else publish(editor)
      })
    },
    dispatch({ command, params = {}, requestId = randomUUID(), editorId }) {
      if (!COMMANDS.has(command)) throw localError('unknown_agent_command')
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{10,80}$/.test(requestId)) throw localError('invalid_request_id')
      const signature = createHash('sha256').update(JSON.stringify({ command, params, editorId })).digest('hex')
      const existing = requests.get(requestId)
      if (existing) {
        if (existing.signature !== signature) throw localError('request_id_reused', 409)
        return existing.promise
      }
      prune()
      if (requests.size >= 200) throw localError('agent_request_limit', 429)
      const available = activeEditors()
      const editor = editorId ? available.find(item => item.id === editorId) : available.length === 1 ? available[0] : undefined
      if (!editor) throw localError(available.length > 1 ? 'multiple_editors_specify_editor_id' : 'editor_not_connected', 409)
      if (editor.queue.length >= 20) throw localError('agent_queue_full', 429)
      let resolve
      const promise = new Promise(done => resolve = done)
      const request = {
        id: requestId, signature, command, params, editorId: editor.id,
        status: 'queued', createdAt: Date.now(), expiresAt: Date.now() + commandTimeoutMs,
        promise, resolve,
      }
      request.timer = setTimeout(() => {
        request.status = 'timed_out'
        editor.queue = editor.queue.filter(item => item.id !== requestId)
        request.response = { requestId, ok: false, error: 'agent_command_timed_out', outcome: 'unknown', status: request.status }
        resolve(request.response)
      }, commandTimeoutMs)
      requests.set(requestId, request)
      editor.queue.push(request)
      publish(editor)
      return promise
    },
    complete(editorId, requestId, response) {
      const request = requests.get(requestId)
      if (!request || request.editorId !== editorId) throw localError('unknown_agent_request', 404)
      if (request.status === 'completed') return
      if (!response || typeof response.ok !== 'boolean') throw localError('invalid_agent_response')
      clearTimeout(request.timer)
      request.status = 'completed'
      request.response = { ...response, requestId, status: 'completed' }
      const editor = editors.get(editorId)
      if (editor) editor.seenAt = Date.now()
      request.resolve(request.response)
    },
    receipt(id) {
      const request = requests.get(id)
      if (!request) throw localError('unknown_agent_request', 404)
      return request.response || { requestId: id, status: request.status }
    },
    close() {
      for (const editor of editors.values()) editor.poll?.(null)
      for (const request of requests.values()) {
        clearTimeout(request.timer)
        if (request.status === 'queued' || request.status === 'dispatched') request.resolve({ requestId: request.id, ok: false, error: 'local_server_stopped' })
      }
    },
  }
}
