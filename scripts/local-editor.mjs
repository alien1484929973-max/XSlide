import { spawn, spawnSync } from 'node:child_process'
import { access, mkdir, open, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const repository = fileURLToPath(new URL('../', import.meta.url))
const action = process.argv[2] || 'start'
const rebuild = process.argv.includes('--rebuild')
const directory = resolve(process.env.PPTIST_LOCAL_DATA_DIR || join(repository, 'backend/data/local-editor'))
const runtimePath = join(directory, 'runtime.json')

const request = async (runtime, path, method = 'GET') => {
  const url = new URL(runtime.url)
  if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('Invalid local runtime URL')
  const response = await fetch(new URL(path, url), {
    method, headers: { Authorization: `Bearer ${runtime.token}` }, signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) throw new Error(`Local server returned HTTP ${response.status}`)
  return response.json()
}
const readRuntime = () => readFile(runtimePath, 'utf8').then(JSON.parse).catch(() => null)
const build = async () => {
  const npm = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  await access(npm)
  for (const name of ['build:player', 'build-only']) {
    const result = spawnSync(process.execPath, [npm, 'run', name], { cwd: repository, stdio: 'inherit', windowsHide: true })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${name} failed`)
  }
}

const run = async () => {
  if (!['start', 'stop', 'status'].includes(action)) throw new Error('Use start, stop or status')
  const runtime = await readRuntime()
  const healthy = runtime && await request(runtime, '/api/agent/health').then(() => true, () => false)
  if (action === 'status') {
    process.stdout.write(healthy ? `PPTist: ${runtime.url}\n` : 'PPTist is stopped.\n')
    return
  }
  if (action === 'stop') {
    if (healthy) await request(runtime, '/api/agent/shutdown', 'POST')
    process.stdout.write(healthy ? 'PPTist stopped.\n' : 'PPTist is already stopped.\n')
    return
  }
  if (healthy) {
    if (rebuild) throw new Error('Stop the local editor before rebuilding')
    process.stdout.write(`PPTist: ${runtime.url}\n`)
    return
  }
  if (rebuild || !await access(join(repository, '.build/frontend/index.html')).then(() => true, () => false)) await build()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') {
    const identity = spawnSync('whoami.exe', [], { encoding: 'utf8', windowsHide: true })
    if (identity.status !== 0) throw new Error('Could not identify the local user')
    const acl = spawnSync('icacls.exe', [directory, '/inheritance:r', '/grant:r', `${identity.stdout.trim()}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F'], { windowsHide: true })
    if (acl.status !== 0) throw new Error('Could not restrict local runtime directory permissions')
  }
  const output = await open(join(directory, 'server.log'), 'a', 0o600)
  const errors = await open(join(directory, 'server-error.log'), 'a', 0o600)
  const child = spawn(process.execPath, [join(repository, 'backend/local-server.mjs')], {
    cwd: repository, detached: true, windowsHide: true, stdio: ['ignore', output.fd, errors.fd],
    env: { ...process.env, PPTIST_LOCAL_DATA_DIR: directory },
  })
  let failure
  child.on('error', error => {
    failure = error
  })
  child.unref()
  await output.close()
  await errors.close()
  for (let attempt = 0; attempt < 40; attempt++) {
    if (failure) throw failure
    if (child.exitCode !== null) throw new Error('Local server exited. See backend/data/local-editor/server-error.log')
    const next = await readRuntime()
    if (next?.pid === child.pid && await request(next, '/api/agent/health').then(() => true, () => false)) {
      process.stdout.write(`PPTist: ${next.url}\n`)
      return
    }
    await delay(250)
  }
  throw new Error('Local server did not become ready. See backend/data/local-editor/server-error.log')
}

run().catch(error => {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
})
