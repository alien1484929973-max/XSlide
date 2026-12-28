import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requestAiDraft } from '../ai-assistant.mjs'
import { startLocalServer } from '../local-server.mjs'

const settings = { baseUrl: 'https://model.example/v1', model: 'test-model', apiKey: 'private-key' }
const response = body => ({ ok: true, json: () => Promise.resolve(body) })

test('AI adapter keeps credentials server-side and accepts only structured drafts', async () => {
  let request
  const result = await requestAiDraft({
    settings,
    task: { action: 'edit', instruction: 'Improve this slide', context: { slide: {} } },
    fetchImpl: (url, init) => {
      request = { url, init }
      return Promise.resolve(response({ choices: [{ message: { content: '```json\n{"action":"edit","summary":"Refined title","operations":[{"type":"element.update","slideId":"slide","elementId":"text","props":{"content":"<p>Improved</p>"}}]}\n```' } }] }))
    },
  })
  assert.equal(result.summary, 'Refined title')
  assert.equal(request.url, 'https://model.example/v1/chat/completions')
  assert.equal(request.init.headers.Authorization, 'Bearer private-key')
  const task = JSON.parse(request.init.body)
  assert.equal(task.response_format.type, 'json_object')
  assert.match(task.messages[0].content, /native XSlide presentations/)
  assert.match(task.messages[0].content, /schemaVersion 6/)
  assert.ok(!JSON.stringify(task.messages).includes('private-key'))
  await assert.rejects(() => requestAiDraft({ settings, task: { action: 'create', instruction: 'New', context: {} }, fetchImpl: () => Promise.resolve(response({ choices: [{ message: { content: '{"action":"edit","summary":"wrong","operations":[]}' } }] })) }), /ai_invalid_response/)
})

test('AI adapter distinguishes provider failures and rejects insecure endpoints', async () => {
  const task = { action: 'create', instruction: 'New deck', context: {} }
  await assert.rejects(() => requestAiDraft({ settings: { ...settings, baseUrl: 'http://remote.example/v1' }, task }), /invalid_ai_base_url/)
  await assert.rejects(() => requestAiDraft({ settings, task, fetchImpl: () => Promise.resolve({ ok: false, status: 401 }) }), /ai_authentication_failed/)
  await assert.rejects(() => requestAiDraft({ settings, task, fetchImpl: () => Promise.resolve({ ok: false, status: 429 }) }), /ai_rate_limited/)
  await assert.rejects(() => requestAiDraft({ settings, task, fetchImpl: () => Promise.reject(new Error('offline')) }), /ai_service_unavailable/)
})

test('AI cancellation forwards an independent request signal', async () => {
  let upstreamSignal
  let upstreamAbort
  const task = { action: 'create', instruction: 'Stop this request', context: {} }
  const controller = new AbortController()
  const pending = requestAiDraft({
    settings, task, signal: controller.signal,
    fetchImpl: (_url, init) => {
      upstreamSignal = init.signal
      upstreamSignal.addEventListener('abort', () => {
        upstreamAbort = upstreamSignal.reason
      })
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason))
      })
    },
  })
  controller.abort()
  await assert.rejects(pending, /ai_cancelled/)
  assert.notEqual(upstreamSignal, controller.signal)
  assert.equal(upstreamAbort.name, 'AbortError')
  assert.equal(upstreamSignal.aborted, true)
})

test('local AI settings never expose the key and generation uses the configured model', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-ai-http-'))
  const frontendDirectory = join(directory, 'frontend')
  await mkdir(frontendDirectory)
  await mkdir(join(directory, 'data'), { recursive: true })
  await writeFile(join(directory, 'data', 'ai-settings.json'), '{}')
  await writeFile(join(frontendDirectory, 'index.html'), '<html><head></head><body>Editor</body></html>')
  const draft = { action: 'create', summary: 'Created a test deck', content: { schemaVersion: 5, slides: [{ id: 'one', elements: [] }] } }
  const server = await startLocalServer({
    dataDirectory: join(directory, 'data'), frontendDirectory, port: 0,
    aiFetch: () => Promise.resolve(response({ choices: [{ message: { content: JSON.stringify(draft) } }] })),
  })
  t.after(async () => {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  })
  const saved = await fetch(`${server.url}/api/ai/settings`, { method: 'PUT', headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(settings) })
  assert.equal(saved.status, 200)
  const publicSettings = (await saved.json()).settings
  assert.equal(publicSettings.keyConfigured, true)
  assert.ok(!JSON.stringify(publicSettings).includes('private-key'))
  assert.equal(publicSettings.model, 'test-model')
  const generated = await fetch(`${server.url}/api/ai/generate`, { method: 'POST', headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ task: { action: 'create', instruction: 'Create a deck', context: {} } }) })
  assert.equal(generated.status, 200)
  assert.deepEqual(await generated.json(), draft)
})

test('disconnecting the browser cancels the upstream model request', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-ai-cancel-'))
  const frontendDirectory = join(directory, 'frontend')
  await mkdir(frontendDirectory)
  await writeFile(join(frontendDirectory, 'index.html'), '<html></html>')
  let cancelled = false
  const server = await startLocalServer({
    dataDirectory: join(directory, 'data'), frontendDirectory, port: 0,
    aiSettings: settings,
    aiFetch: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        cancelled = true
        reject(init.signal.reason)
      })
    }),
  })
  t.after(async () => {
    await server.close()
    await rm(directory, { recursive: true, force: true })
  })
  const controller = new AbortController()
  const pending = fetch(`${server.url}/api/ai/generate`, {
    method: 'POST', signal: controller.signal,
    headers: { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: { action: 'create', instruction: 'Cancel', context: {} } }),
  }).catch(() => undefined)
  await new Promise(done => setTimeout(done, 50))
  controller.abort()
  await pending
  for (let attempt = 0; attempt < 40 && !cancelled; attempt++) await new Promise(done => setTimeout(done, 10))
  assert.equal(cancelled, true)
})
