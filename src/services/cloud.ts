import { isEmbedded, requestDocument, type DocumentCommand } from './embedded'
import type { CloudDocument, CloudDocumentSummary, CloudUser, MediaSettings, PresentationContent } from '@/types/cloud'

const API_BASE = '/api/cloud'

export class CloudApiError extends Error {
  status: number
  code: string
  data: Record<string, unknown>

  constructor(status: number, data: Record<string, unknown>) {
    super(String(data.error || 'request_failed'))
    this.status = status
    this.code = String(data.error || 'request_failed')
    this.data = data
  }
}

const request = async <T>(path: string, options: RequestInit = {}): Promise<T> => {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })

  const data = await response.json().catch(() => ({})) as Record<string, unknown>
  if (!response.ok) throw new CloudApiError(response.status, data)
  return data as T
}

const documentRequest = async <T>(command: DocumentCommand, path: string, method = 'GET', body?: object) => {
  if (!isEmbedded()) return request<T>(path, { method, body: body && JSON.stringify(body) })
  const result = await requestDocument(command)
  if (result.status !== 200) throw new CloudApiError(result.status, result.data)
  return result.data as T
}

export const cloudApi = {
  login(username: string, password: string) {
    return request<{ user: CloudUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    })
  },

  logout() {
    return request<{ ok: true }>('/auth/logout', { method: 'POST' })
  },

  me() {
    if (isEmbedded()) return Promise.resolve({ user: { id: 0, username: '教师端' } })
    return request<{ user: CloudUser }>('/auth/me')
  },

  getMediaSettings() {
    return request<{ settings: MediaSettings }>('/media/settings')
  },

  saveMediaSettings(apiKey: string) {
    return request<{ settings: MediaSettings }>('/media/settings', {
      method: 'PUT',
      body: JSON.stringify({ apiKey }),
    })
  },

  deleteMediaSettings() {
    return request<{ ok: true }>('/media/settings', { method: 'DELETE' })
  },

  listDocuments() {
    return documentRequest<{ documents: CloudDocumentSummary[] }>({ action: 'list' }, '/documents')
  },

  getDocument(id: string) {
    return documentRequest<{ document: CloudDocument }>({ action: 'get', id }, `/documents/${id}`)
  },

  createDocument(title: string, content: PresentationContent) {
    return documentRequest<{ document: CloudDocument }>({ action: 'create', title, content }, '/documents', 'POST', { title, content })
  },

  saveDocument(id: string, title: string, content: PresentationContent, revision: number) {
    return documentRequest<{ document: Pick<CloudDocumentSummary, 'id' | 'title' | 'slideCount' | 'revision' | 'updatedAt'> }>(
      { action: 'save', id, title, content, revision }, `/documents/${id}`, 'PUT', { title, content, revision },
    )
  },

  renameDocument(id: string, title: string, revision: number) {
    return documentRequest<{ document: Pick<CloudDocumentSummary, 'id' | 'title' | 'revision' | 'updatedAt'> }>(
      { action: 'rename', id, title, revision }, `/documents/${id}`, 'PATCH', { title, revision },
    )
  },

  duplicateDocument(id: string, revision?: number) {
    return documentRequest<{ document: CloudDocumentSummary }>({ action: 'duplicate', id, revision }, `/documents/${id}/duplicate`, 'POST')
  },

  deleteDocument(id: string, revision?: number) {
    return documentRequest<{ ok: true }>({ action: 'delete', id, revision }, `/documents/${id}`, 'DELETE')
  },
}
