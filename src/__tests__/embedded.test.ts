import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptsTeacher, connectEditor, notifyUnsaved, requestDocument } from '../services/embedded'
import { cloudApi, CloudApiError } from '../services/cloud'

test('desktop accepts only the current teacher origin specified by the packaged host', t => {
  const teacher = 'https://192.168.1.10:5443'
  const location = { origin: 'https://xslide.localhost', search: '?embed=xclass&origin=https://example.org' }
  let content = ''
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => ({ content }) } })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'document')
  })
  assert.equal(acceptsTeacher(teacher), false)
  content = teacher
  assert.equal(acceptsTeacher(teacher), true)
  assert.equal(acceptsTeacher('https://192.168.1.10:5445'), false)
  assert.equal(acceptsTeacher('https://example.org'), false)
  assert.equal(acceptsTeacher('https://tea.kjxs.site'), false)
  location.origin = 'http://127.0.0.1:5190'
  assert.equal(acceptsTeacher(teacher), false)
  assert.equal(acceptsTeacher('https://tea.kjxs.site'), true)
})

test('only the expected parent connects and document responses keep their own sequence', async t => {
  const parent = {}
  const frame = Object.assign(new EventTarget(), { parent, location: { search: '?embed=xclass' } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: frame })
  t.after(() => Reflect.deleteProperty(globalThis, 'window'))
  const messages: Record<string, unknown>[] = []
  const port = {
    postMessage: (data: Record<string, unknown>) => messages.push(data),
    onmessage: (event: { data: object }) => assert.fail(JSON.stringify(event.data)),
  }
  const send = (source: object, origin: string) => frame.dispatchEvent(Object.assign(new Event('message'), {
    source, origin, ports: [port], data: 'xslide:connect:1',
  }))
  const ready = connectEditor()
  send(parent, 'https://example.org')
  send({}, 'http://127.0.0.1:5174')
  assert.equal((await requestDocument({ action: 'list' })).status, 503)
  assert.equal(messages.length, 0)
  send(parent, 'http://127.0.0.1:5174')
  await ready
  notifyUnsaved(true)
  const list = cloudApi.listDocuments()
  const remove = cloudApi.deleteDocument('sample', 3)
  assert.deepEqual(messages.slice(0, 2), [{ type: 'ready' }, { type: 'dirty', dirty: true }])
  assert.deepEqual(messages[3].command, { action: 'delete', id: 'sample', revision: 3 })
  port.onmessage({ data: { sequence: messages[3].sequence, status: 409, data: { error: 'conflict' } } })
  port.onmessage({ data: { sequence: messages[2].sequence, status: 200, data: { documents: [] } } })
  await assert.rejects(remove, (err: unknown) => err instanceof CloudApiError && err.status === 409)
  assert.deepEqual(await list, { documents: [] })
})
