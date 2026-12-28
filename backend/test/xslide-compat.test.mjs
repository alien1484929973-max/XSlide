import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { initialAiSettings } from '../ai-assistant.mjs'
import { cloudConfigPath, envSource, envValue } from '../env.mjs'
import { createLocalDocumentStore } from '../local-documents.mjs'
import { startLocalServer } from '../local-server.mjs'

const run = promisify(execFile)
const cli = async (entry, args, settings) => {
  const script = fileURLToPath(new URL(`../../scripts/${entry}.mjs`, import.meta.url))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:PPTIST|XSLIDE)_/i.test(name)))
  const { stdout } = await run(process.execPath, [script, ...args], {
    env: { ...env, ...settings }, timeout: 10_000, windowsHide: true,
  })
  return stdout
}

const temporaryDirectory = async t => {
  const directory = await mkdtemp(join(tmpdir(), 'xslide-compat-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('XSlide settings take precedence as a family, with legacy names and cloud paths as fallbacks', async t => {
  const legacy = { PPTIST_LOCAL_PORT: '5191', PPTIST_DATABASE_URL: 'legacy' }
  assert.equal(envValue('LOCAL_PORT', legacy), '5191')
  assert.equal(envValue('LOCAL_PORT', { ...legacy, XSLIDE_LOCAL_PORT: '5192' }), '5192')
  assert.equal(envSource('DATABASE_URL', legacy).value, 'legacy')
  assert.deepEqual(envSource('DATABASE_URL', { ...legacy, XSLIDE_DATABASE_URL_FILE: 'current' }), {
    value: undefined, file: 'current',
  })
  const root = await temporaryDirectory(t)
  const previous = join(root, 'pptist-cloud', 'database-url')
  const current = join(root, 'xslide-cloud', 'database-url')
  assert.equal(cloudConfigPath('database-url', root), current)
  await mkdir(join(root, 'pptist-cloud'))
  await writeFile(previous, 'legacy')
  assert.equal(cloudConfigPath('database-url', root), previous)
  await mkdir(join(root, 'xslide-cloud'))
  await writeFile(current, 'current')
  assert.equal(cloudConfigPath('database-url', root), current)
})

test('legacy local documents remain writable and both command names use the same runtime protocol', async t => {
  const root = await temporaryDirectory(t)
  const data = join(root, 'legacy-data')
  const frontend = join(root, 'frontend')
  await mkdir(frontend)
  await writeFile(join(frontend, 'index.html'), '<html><head></head></html>')
  const existing = await createLocalDocumentStore(join(data, 'documents'))
  const previous = await existing.create('Old', {
    schemaVersion: 5, width: 1000, height: 562.5, theme: {},
    slides: [{ id: 's1', elements: [], remark: 'Existing content' }],
  })
  const oldSettings = {
    PPTIST_LOCAL_DATA_DIR: data, PPTIST_LOCAL_FRONTEND_DIR: frontend, PPTIST_LOCAL_PORT: '0',
    PPTIST_AI_MODEL: 'legacy-model', PPTIST_AI_API_KEY: 'legacy-test', PPTIST_AI_BASE_URL: 'https://example.invalid/v1',
  }
  const currentSettings = { XSLIDE_LOCAL_DATA_DIR: data }
  const saved = process.env
  const clean = Object.fromEntries(Object.entries(saved).filter(([name]) => !/^(?:PPTIST|XSLIDE)_/i.test(name)))
  let server
  try {
    process.env = { ...clean, ...oldSettings }
    assert.equal((await initialAiSettings()).model, 'legacy-model')
    const file = join(root, 'test-key')
    await writeFile(file, 'current-test\n')
    process.env.XSLIDE_AI_API_KEY_FILE = file
    assert.equal((await initialAiSettings()).apiKey, 'current-test')
    server = await startLocalServer()
    const legacyStatus = JSON.parse(await cli('agent', ['status'], oldSettings))
    const currentStatus = JSON.parse(await cli('xslide', ['status'], currentSettings))
    assert.equal(currentStatus.protocolVersion, 1)
    assert.deepEqual(currentStatus, legacyStatus)
    assert.deepEqual(JSON.parse(await cli('agent', ['status', '--runtime', server.runtimePath], {})), currentStatus)
    await assert.rejects(cli('xslide', ['status', 'unexpected'], currentSettings), error => {
      assert.equal(error.code, 1)
      assert.deepEqual(JSON.parse(error.stderr), { ok: false, error: 'Unexpected argument: unexpected' })
      return true
    })
    assert.match(await cli('local-editor', ['status'], currentSettings), /^XSlide: http:\/\/127\.0\.0\.1:/)
    await server.close()
    server = undefined
    process.env = {
      ...clean, ...currentSettings,
      PPTIST_LOCAL_DATA_DIR: join(root, 'wrong-directory'),
      XSLIDE_LOCAL_FRONTEND_DIR: frontend, XSLIDE_LOCAL_PORT: '0',
    }
    server = await startLocalServer()
    const url = `${server.url}/api/cloud/documents/${previous.id}`
    const headers = { Authorization: `Bearer ${server.token}`, 'Content-Type': 'application/json' }
    const { document } = await (await fetch(url, { headers })).json()
    assert.equal(document.content.slides[0].remark, 'Existing content')
    const update = await fetch(url, {
      method: 'PUT', headers, body: JSON.stringify({ ...document, title: 'Edited' }),
    })
    assert.equal(update.status, 200)
    assert.equal((await existing.get(previous.id)).revision, 2)
    assert.equal((await existing.get(previous.id)).title, 'Edited')
    assert.equal(JSON.parse(await readFile(join(data, 'runtime.json'), 'utf8')).url, server.url)
    const help = await cli('xslide', ['--help'], currentSettings)
    assert.match(help, /^XSlide local agent CLI/)
    assert.match(help, /Usage: xslide/)
    assert.equal(await cli('agent', ['help'], oldSettings), help)
  }
  finally {
    process.env = saved
    await server?.close()
  }
})
