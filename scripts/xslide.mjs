#!/usr/bin/env node
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { basename, dirname, extname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { envValue } from '../backend/env.mjs'

const repository = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const command = args.shift() || 'help'
const readJSON = async path => JSON.parse((await readFile(resolve(path), 'utf8')).replace(/^\uFEFF/, ''))
const help = `XSlide local agent CLI (JSON output)
Usage: xslide <command> [options]
       npm run xslide -- <command> [options]

  status                                      editor connections and media status
  schema                                      supported commands and operations
  state [--out document-state.json]            native JSON + document fingerprint
  create [--title NAME] [--file document.json]  create a new document
  open --id DOCUMENT_ID                       open a saved document
  save | undo | redo                          save / one history step
  goto --slide 0                              select a slide (zero based)
  apply --file operations.json [--dry-run]     validate/apply an atomic batch
        [--preview preview.png]               also return a preview file
  preview [--slide 0] [--step 0] [--width 1600] --out preview.png
  upload --file image.png [--kind image] [--document DOCUMENT_ID]
  receipt --id REQUEST_ID                     inspect a timed-out request
  media-config --key-file PATH                bind the remote Media API key

Global: --editor ID, --request-id ID, --runtime PATH
apply accepts either an operations array (reads current state first) or a complete
{ documentId, baseFingerprint, operations } envelope from an earlier state read.
Never automatically retry a timed-out mutation with a new request ID.
`

const run = async () => {
  const options = {}
  for (let index = 0; index < args.length; index++) {
    if (!args[index].startsWith('--')) throw new Error(`Unexpected argument: ${args[index]}`)
    const key = args[index].slice(2)
    options[key] = args[index + 1] && !args[index + 1].startsWith('--') ? args[++index] : true
  }
  if (command === 'help' || command === '--help') {
    process.stdout.write(help)
    return
  }
  const dataDirectory = envValue('LOCAL_DATA_DIR') || resolve(repository, 'backend/data/local-editor')
  const runtimePath = options.runtime || resolve(dataDirectory, 'runtime.json')
  const runtime = await readJSON(runtimePath).catch(() => {
    throw new Error('XSlide local editor is not running. Run npm run local:start first.')
  })
  const url = new URL(runtime.url)
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('Invalid local runtime URL')
  const request = async (path, init = {}) => {
    const response = await fetch(new URL(path, url), {
      ...init,
      headers: { Authorization: `Bearer ${runtime.token}`, ...init.headers },
      signal: AbortSignal.timeout(125_000),
    })
    const value = await response.json()
    if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`)
    return value
  }
  const dispatch = async (name, params = {}, requestId = randomUUID()) => {
    const value = await request('/api/agent/commands', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: name, params, requestId, ...(options.editor ? { editorId: options.editor } : {}) }),
    })
    if (!value.ok) {
      process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
      process.exitCode = 1
      return null
    }
    return value
  }
  const savePreview = async (preview, path) => {
    if (!preview?.image?.startsWith('data:image/png;base64,')) throw new Error('Preview image is missing')
    const destination = resolve(path || resolve(dataDirectory, 'previews', `slide-${preview.slideIndex + 1}.png`))
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, Buffer.from(preview.image.split(',', 2)[1], 'base64'))
    const metadata = { ...preview }
    delete metadata.image
    return { path: destination, ...metadata }
  }
  const print = value => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  if (command === 'status') return print(await request('/api/agent/health'))
  if (command === 'receipt') return print(await request(`/api/agent/requests/${encodeURIComponent(options.id || '')}`))
  if (command === 'media-config') {
    if (!options['key-file']) throw new Error('--key-file is required; never put a key in a command argument')
    const apiKey = (await readFile(resolve(options['key-file']), 'utf8')).trim()
    return print(await request('/api/cloud/media/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey }) }))
  }
  if (command === 'upload') {
    if (!options.file) throw new Error('--file is required')
    let documentId = options.document
    if (!documentId) {
      const state = await dispatch('state')
      if (!state) return
      documentId = state.result.documentId
    }
    const extension = extname(options.file).toLowerCase()
    const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm' }
    const mime = types[extension] || 'application/octet-stream'
    const kind = options.kind || (extension === '.svg' ? 'svg' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : 'image')
    const query = new URLSearchParams({ kind, filename: basename(options.file) })
    const body = await readFile(resolve(options.file))
    return print(await request(`/api/cloud/documents/${encodeURIComponent(documentId)}/media?${query}`, { method: 'PUT', headers: { 'Content-Type': mime }, body }))
  }
  let name = command
  let params = {}
  if (command === 'create') {
    name = 'document.create'
    params = { title: options.title, ...(options.file ? { content: await readJSON(options.file) } : {}) }
  }
  else if (command === 'open') {
    name = 'document.open'
    params = { documentId: options.id }
  }
  else if (command === 'save') name = 'document.save'
  else if (command === 'undo') name = 'history.undo'
  else if (command === 'redo') name = 'history.redo'
  else if (command === 'goto') {
    name = 'slide.goto'
    params = { slideIndex: Number(options.slide) }
  }
  else if (command === 'preview') {
    params = {
      ...(options.slide === undefined ? {} : { slideIndex: Number(options.slide) }),
      ...(options.step === undefined ? {} : { stepIndex: Number(options.step) }),
      ...(options.width === undefined ? {} : { width: Number(options.width) }),
    }
  }
  else if (command === 'apply') {
    if (!options.file) throw new Error('--file is required')
    const input = await readJSON(options.file)
    if (Array.isArray(input)) {
      const state = await dispatch('state')
      if (!state) return
      params = { documentId: state.result.documentId, baseFingerprint: state.result.baseFingerprint, operations: input }
    }
    else params = input
    params.dryRun = options['dry-run'] === true
  }
  else if (!['state', 'schema'].includes(command)) throw new Error(`Unknown command: ${command}`)
  const result = await dispatch(name, params, options['request-id'] || randomUUID())
  if (!result) return
  if (command === 'preview') result.result = await savePreview(result.result, options.out)
  else if (options.out) {
    await mkdir(dirname(resolve(options.out)), { recursive: true })
    await writeFile(resolve(options.out), JSON.stringify(result.result, null, 2), 'utf8')
  }
  if (options.preview && command !== 'preview') {
    const preview = await dispatch('preview')
    if (preview) result.preview = await savePreview(preview.result, options.preview === true ? undefined : options.preview)
    else result.previewError = 'preview_failed; the edit was already applied'
  }
  print(result)
}

run().catch(error => {
  process.stderr.write(`${JSON.stringify({ ok: false, error: error.message })}\n`)
  process.exitCode = 1
})
