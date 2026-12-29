import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, stat, unlink } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { createLocalDocumentStore, atomicWriteJson, localError, summaryOf } from './local-documents.mjs'
import { createAgentBridge, AGENT_PROTOCOL_VERSION } from './agent-bridge.mjs'
import { uploadRemoteMedia, validateMediaApiKey } from './media.mjs'
import { downloadExportImage } from './export-image.mjs'
import { readSizedUpload } from './image-optimizer.mjs'
import { inspectLocalImage } from './local-images.mjs'
import { initialAiSettings, normalizeAiSettings, requestAiDraft } from './ai-assistant.mjs'
import { envSource, envValue } from './env.mjs'

const fullDocument = document => ({ ...summaryOf(document), content: document.content })
const repository = fileURLToPath(new URL('../', import.meta.url))
const json = (res, status, value, headers = {}) => {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), ...headers })
  res.end(body)
}
const readJson = async req => {
  const body = await readSizedUpload(req, 50 * 1024 * 1024)
  try {
    return body.length ? JSON.parse(body.toString('utf8')) : {}
  }
  catch {
    throw localError('invalid_json')
  }
}
const equalSecret = (a, b) => {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.map': 'application/json', '.tgz': 'application/gzip' }

export const startLocalServer = async (options = {}) => {
  const dataDirectory = resolve(options.dataDirectory || envValue('LOCAL_DATA_DIR') || join(repository, 'backend/data/local-editor'))
  const frontendDirectory = resolve(options.frontendDirectory || envValue('LOCAL_FRONTEND_DIR') || join(repository, '.build/frontend'))
  await stat(join(frontendDirectory, 'index.html')).catch(() => {
    throw localError('frontend_not_built_run_npm_run_local', 503)
  })
  await mkdir(dataDirectory, { recursive: true })
  const documents = await createLocalDocumentStore(join(dataDirectory, 'documents'))
  const bridge = createAgentBridge(options.bridgeOptions)
  const agentToken = randomBytes(32).toString('base64url')
  const browserSession = randomBytes(32).toString('base64url')
  const runtimePath = join(dataDirectory, 'runtime.json')
  const credentialPath = join(dataDirectory, 'media-credential.json')
  const aiSettingsPath = join(dataDirectory, 'ai-settings.json')
  let aiSettings = options.aiSettings || await (async () => {
    try {
      const saved = JSON.parse(await readFile(aiSettingsPath, 'utf8'))
      // Deleting the model connection intentionally stores an empty object.
      // Treat it as unconfigured instead of making every later restart fail.
      return Object.keys(saved).length ? normalizeAiSettings(saved) : {}
    }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      return initialAiSettings()
    }
  })()
  const aiStatus = () => ({
    configured: Boolean(aiSettings.baseUrl && aiSettings.model),
    baseUrl: aiSettings.baseUrl || '', model: aiSettings.model || '',
    keyConfigured: Boolean(aiSettings.apiKey),
    maskedKey: aiSettings.apiKey ? `••••••••${aiSettings.apiKey.slice(-4)}` : '',
    updatedAt: aiSettings.updatedAt,
  })
  let credential
  try {
    credential = JSON.parse(await readFile(credentialPath, 'utf8'))
  }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    const { value, file } = envSource('MEDIA_API_KEY')
    credential = { apiKey: value || (file ? (await readFile(file, 'utf8')).trim() : '') }
  }
  const publicBase = (envValue('MEDIA_PUBLIC_BASE') || 'https://media.kjxs.site').replace(/\/+$/, '')
  const settings = () => ({ configured: Boolean(credential.apiKey), maskedKey: credential.apiKey ? `••••••••${credential.apiKey.slice(-4)}` : '', publicBaseUrl: publicBase, updatedAt: credential.updatedAt })
  const user = { id: 1, username: '本地' }

  const handle = async (req, res) => {
    if (req.headers.host !== new URL(origin).host) throw localError('invalid_host', 403)
    const url = new URL(req.url || '/', origin)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const method = req.method || 'GET'
    const api = path.startsWith('/api/')
    const bearer = equalSecret(req.headers.authorization?.replace(/^Bearer /, ''), agentToken)
    const cookie = String(req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith('pptist_local_session='))?.slice('pptist_local_session='.length)
    const browser = equalSecret(cookie, browserSession)
    if (api) {
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== origin)) throw localError('invalid_origin', 403)
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !bearer && req.headers.origin !== origin) throw localError('invalid_origin', 403)
      if (path === '/api/cloud/auth/me' && method === 'GET') {
        return json(res, 200, { user, mode: 'local' }, { 'Set-Cookie': `pptist_local_session=${browserSession}; Path=/; HttpOnly; SameSite=Strict` })
      }
      if (!bearer && !browser) throw localError('unauthorized', 401)

      if (path === '/api/cloud/health' && method === 'GET') return json(res, 200, { status: 'ok', database: 'local-files' })
      if (path === '/api/agent/bootstrap' && method === 'GET') return json(res, 200, { protocolVersion: AGENT_PROTOCOL_VERSION })
      if (path === '/api/ai/settings') {
        if (method === 'GET') return json(res, 200, { settings: aiStatus() })
        if (method === 'PUT') {
          const body = await readJson(req)
          aiSettings = normalizeAiSettings({ ...body, apiKey: body.apiKey || aiSettings.apiKey })
          await atomicWriteJson(aiSettingsPath, aiSettings)
          return json(res, 200, { settings: aiStatus() })
        }
        if (method === 'DELETE') {
          aiSettings = {}
          await atomicWriteJson(aiSettingsPath, aiSettings)
          return json(res, 200, { settings: aiStatus() })
        }
      }
      if (path === '/api/ai/generate' && method === 'POST') {
        const body = await readJson(req)
        const controller = new AbortController()
        res.once('close', () => {
          if (!res.writableEnded) controller.abort()
        })
        const result = await requestAiDraft({ settings: aiSettings, task: body.task, fetchImpl: options.aiFetch, signal: controller.signal })
        return json(res, 200, result)
      }
      if (path === '/api/agent/health' && method === 'GET') return json(res, 200, { mode: 'local', ...bridge.status(), media: settings() })
      if (path === '/api/agent/shutdown' && method === 'POST') {
        if (!bearer) throw localError('agent_token_required', 401)
        json(res, 200, { ok: true })
        setTimeout(() => {
          void shutdown()
        }, 50)
        return
      }
      if (path === '/api/agent/editor/poll' && method === 'GET') {
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const command = await bridge.poll(url.searchParams.get('editorId'), controller.signal)
        if (!res.destroyed) json(res, 200, { command })
        return
      }
      if (path === '/api/agent/editor/result' && method === 'POST') {
        const body = await readJson(req)
        bridge.complete(body.editorId, body.requestId, body.response)
        return json(res, 200, { ok: true })
      }
      if (path === '/api/agent/commands' && method === 'POST') {
        if (!bearer) throw localError('agent_token_required', 401)
        const response = await bridge.dispatch(await readJson(req))
        return json(res, 200, response)
      }
      const receipt = path.match(/^\/api\/agent\/requests\/([a-zA-Z0-9-]+)$/)
      if (receipt && method === 'GET') {
        if (!bearer) throw localError('agent_token_required', 401)
        return json(res, 200, bridge.receipt(receipt[1]))
      }
      if (path === '/api/cloud/media/settings') {
        if (method === 'GET') return json(res, 200, { settings: settings() })
        if (method === 'PUT') {
          const body = await readJson(req)
          const apiKey = String(body.apiKey || '').trim()
          if (apiKey.length < 16 || apiKey.length > 512) throw localError('invalid_media_api_key')
          await validateMediaApiKey(apiKey)
          credential = { apiKey, updatedAt: new Date().toISOString() }
          await atomicWriteJson(credentialPath, credential)
          return json(res, 200, { settings: settings() })
        }
        if (method === 'DELETE') {
          credential = { apiKey: '' }
          await atomicWriteJson(credentialPath, credential)
          return json(res, 200, { ok: true })
        }
      }
      if (path === '/api/cloud/export/image' && method === 'GET') {
        const source = url.searchParams.get('source') || ''
        let image
        // The configured Media origin is explicitly trusted. Keep general URL
        // downloads on the existing DNS-pinned exporter, including redirect checks.
        if (new URL(source).origin === new URL(publicBase).origin) {
          const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
          const contentType = response.headers.get('content-type') || ''
          if (!response.ok || !contentType.startsWith('image/')) throw localError('export_image_download_failed', 502)
          image = { body: await readSizedUpload(response.body, 25 * 1024 * 1024), contentType }
        }
        else image = await downloadExportImage(source)
        res.writeHead(200, { 'Content-Type': image.contentType, 'Content-Length': image.body.length, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
        return res.end(image.body)
      }
      if (path === '/api/cloud/documents') {
        if (method === 'GET') return json(res, 200, { documents: await documents.list() })
        if (method === 'POST') {
          const body = await readJson(req)
          return json(res, 201, { document: fullDocument(await documents.create(body.title, body.content)) })
        }
      }
      const match = path.match(/^\/api\/cloud\/documents\/([0-9a-f-]+)(?:\/(media|duplicate))?$/i)
      if (match) {
        const [, id, action] = match
        if (action === 'media' && method === 'PUT') {
          await documents.get(id)
          if (!credential.apiKey && url.searchParams.get('localImage') === '1' && url.searchParams.get('kind') === 'image') {
            return json(res, 201, { success: true, localImage: await inspectLocalImage(req) })
          }
          if (!credential.apiKey) throw localError('media_not_configured', 409)
          const result = await uploadRemoteMedia({ req, apiKey: credential.apiKey, mediaPrefix: `xslide/local/ppt-${id.slice(0, 8)}`, requestUrl: url })
          return json(res, 201, result)
        }
        if (action === 'duplicate' && method === 'POST') return json(res, 201, { document: fullDocument(await documents.duplicate(id)) })
        if (!action) {
          if (method === 'GET') return json(res, 200, { document: fullDocument(await documents.get(id)) })
          if (method === 'PUT') {
            const body = await readJson(req)
            return json(res, 200, { document: summaryOf(await documents.save(id, body.title, body.content, body.revision)) })
          }
          if (method === 'PATCH') {
            const body = await readJson(req)
            return json(res, 200, { document: summaryOf(await documents.rename(id, body.title, body.revision)) })
          }
          if (method === 'DELETE') {
            await documents.remove(id)
            return json(res, 200, { ok: true })
          }
        }
        throw localError('method_not_allowed', 405)
      }
      throw localError('not_found', 404)
    }

    if (method !== 'GET' && method !== 'HEAD') throw localError('method_not_allowed', 405)
    const decoded = decodeURIComponent(url.pathname)
    const staticPath = resolve(frontendDirectory, `.${decoded === '/' ? '/index.html' : decoded}`)
    const fromRoot = relative(frontendDirectory, staticPath)
    if (fromRoot.startsWith('..') || isAbsolute(fromRoot)) throw localError('not_found', 404)
    const file = await stat(staticPath).catch(() => {
      throw localError('not_found', 404)
    })
    if (!file.isFile()) throw localError('not_found', 404)
    if (extname(staticPath) === '.html') {
      const html = (await readFile(staticPath, 'utf8')).replace('</head>', '<meta name="xslide-mode" content="local"><meta name="pptist-mode" content="local"></head>')
      const parents = url.searchParams.get('embed') === 'xclass'
        ? 'https://tea.kjxs.site http://127.0.0.1:5174 http://localhost:5174 http://127.0.0.1:5551 http://localhost:5551'
        : "'none'"
      res.setHeader('Content-Security-Policy', 'frame-ancestors ' + parents)
      res.writeHead(200, { 'Content-Type': mimeTypes['.html'], 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(html) })
      return res.end(method === 'HEAD' ? undefined : html)
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(staticPath)] || 'application/octet-stream', 'Content-Length': file.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
    if (method === 'HEAD') return res.end()
    createReadStream(staticPath).pipe(res)
  }
  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      json(res, error.status || 500, { error: error.status ? error.message : 'local_server_error' })
    })
  })
  server.requestTimeout = 130_000
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? Number(envValue('LOCAL_PORT') || 5190), '127.0.0.1', done)
  })
  const origin = `http://127.0.0.1:${server.address().port}`
  await atomicWriteJson(runtimePath, { url: origin, token: agentToken, pid: process.pid, protocolVersion: AGENT_PROTOCOL_VERSION })
  const shutdown = async () => {
    bridge.close()
    server.closeAllConnections()
    await new Promise(done => server.close(done))
    const runtime = JSON.parse(await readFile(runtimePath, 'utf8').catch(() => '{}'))
    if (runtime.token === agentToken) await unlink(runtimePath)
  }
  return { url: origin, runtimePath, token: agentToken, close: shutdown }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const local = await startLocalServer()
  process.stdout.write(`XSlide local editor: ${local.url}\nCLI: npm run xslide -- status\n`)
  const stop = () => local.close().then(() => process.exit(0))
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
