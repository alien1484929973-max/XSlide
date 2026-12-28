import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const npmCli = process.env.npm_execpath
if (!npmCli) throw new Error('npm_execpath is required to verify the packed consumer')
const execNpm = (args, options) => exec(process.execPath, [npmCli, ...args], options)
const packageDirectory = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
const typescriptCli = fileURLToPath(new URL('../../../node_modules/typescript/bin/tsc', import.meta.url))
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'xslide-player-consumer-'))
const packDirectory = join(temporaryDirectory, 'pack')
const consumerDirectory = join(temporaryDirectory, 'consumer')

try {
  await mkdir(packDirectory)
  await mkdir(consumerDirectory)
  const { stdout } = await execNpm([
    'pack',
    '--ignore-scripts',
    '--json',
    '--pack-destination',
    packDirectory,
  ], { cwd: packageDirectory, maxBuffer: 10 * 1024 * 1024 })
  const packOutput = JSON.parse(stdout)
  const packResults = Array.isArray(packOutput) ? packOutput : Object.values(packOutput)
  assert.equal(packResults.length, 1, 'npm pack must produce exactly one tarball')
  const [packResult] = packResults
  const tarball = join(packDirectory, packResult.filename)
  await readFile(tarball)

  await writeFile(join(consumerDirectory, 'package.json'), JSON.stringify({
    name: 'xslide-player-isolated-consumer',
    private: true,
    type: 'module',
  }, null, 2), 'utf8')
  await execNpm([
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--prefer-offline',
    tarball,
  ], { cwd: consumerDirectory, maxBuffer: 10 * 1024 * 1024 })

  const smokeFile = join(consumerDirectory, 'smoke.mjs')
  await writeFile(smokeFile, `
import assert from 'node:assert/strict'
import {
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH,
  PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH,
  analyzePresentationResources,
  parsePlayerDocument,
  readPlayerDocument,
} from 'xslide-presentation-player'

const json = JSON.stringify({
  schemaVersion: 2,
  width: 1000,
  height: 562.5,
  slides: [{ id: 'consumer', elements: [{
    id: 'audio', type: 'audio', left: 0, top: 0, width: 40, height: 40,
    src: 'https://media.example.test/audio.mp3',
  }] }],
})
const document = parsePlayerDocument(json)
assert.equal(XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH, 'xslide/presentation.json')
assert.equal(PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH, 'pptist/presentation.json')
assert.equal((await readPlayerDocument(new Blob([json]))).slides[0].id, 'consumer')
assert.equal(analyzePresentationResources(document).portable, true)
`, 'utf8')
  await exec(process.execPath, [smokeFile], { cwd: consumerDirectory, maxBuffer: 10 * 1024 * 1024 })

  const typeSmokeFile = join(consumerDirectory, 'smoke.ts')
  await writeFile(typeSmokeFile, `
import {
  XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH,
  PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH,
  analyzePresentationResources,
  createPresentationPlayer,
  definePresentationWidget,
  parsePlayerDocument,
  readPlayerDocument,
  type PlayerDocument,
  type PlayerChartType,
  type PlayerNavigation,
  type PlayerResourceReport,
  type PlayerWidgetPlaybackEvent,
  type PlayerWidgetStateStore,
} from 'xslide-presentation-player'

const source = '{"width":1000,"height":562.5,"slides":[]}'
const presentation: PlayerDocument = parsePlayerDocument(source)
const funnel: PlayerChartType = 'funnel'
const hidden: PlayerDocument = { schemaVersion: 6, width: 1000, height: 562.5, slides: [
  { id: 'optional', hidden: true, elements: [] },
] }
void [funnel, hidden]
const report: PlayerResourceReport = analyzePresentationResources(presentation)
const pending: Promise<PlayerDocument> = readPlayerDocument(new Blob([source]))
const player = createPresentationPlayer(document.createElement('div'), source, {
  onNavigationStart: (intent: PlayerNavigation) => void intent.from.stepIndex,
})
const widgetStateStore: PlayerWidgetStateStore = {
  get: key => sessionStorage.getItem(key),
  set: (key, value) => sessionStorage.setItem(key, JSON.stringify(value)),
}
const widget = definePresentationWidget({
  id: 'counter',
  render({ getState, setState, onPlaybackChange }) {
    const count = getState<number>() || 0
    setState(count + 1)
    onPlaybackChange((event: PlayerWidgetPlaybackEvent) => console.log(event.stepIndex))
  },
})
createPresentationPlayer(document.createElement('div'), source, { widgets: { counter: widget }, widgetStateStore })
const embeddedPath: 'xslide/presentation.json' = XSLIDE_PPTX_EMBEDDED_DOCUMENT_PATH
const oldPath: 'pptist/presentation.json' = PPTIST_PPTX_EMBEDDED_DOCUMENT_PATH
void [report, pending, player, embeddedPath, oldPath]
`, 'utf8')
  await exec(process.execPath, [
    typescriptCli,
    '--noEmit',
    '--strict',
    '--target', 'ES2020',
    '--module', 'ESNext',
    '--moduleResolution', 'Bundler',
    '--lib', 'ES2020,DOM',
    '--skipLibCheck', 'false',
    typeSmokeFile,
  ], { cwd: consumerDirectory, maxBuffer: 10 * 1024 * 1024 })

  // eslint-disable-next-line no-console
  console.log(`Verified isolated npm install and TypeScript consumer from ${packResult.filename}.`)
}
finally {
  await rm(temporaryDirectory, { recursive: true, force: true })
}
