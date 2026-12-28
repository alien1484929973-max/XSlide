import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { transformWithEsbuild } from 'vite'

// Read the two self-contained controllers through the same TS transform.
// The baseline is the last preserved local working tree, before the merge.
const file = 'packages/presentation-core/src/player.ts'
const baseline = process.argv[2] || '75bc3512'
const version = async ref => {
  const source = ref === 'working'
    ? (await import('node:fs')).readFileSync(file, 'utf8')
    : execFileSync('git', ['show', `${ref}:${file}`], { encoding: 'utf8' })
  const { code } = await transformWithEsbuild(source, file, { loader: 'ts', format: 'esm', target: 'es2022' })
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}
const before = await version(baseline)
const after = await version('working')

const deck = (pages, effects, together) => Array.from({ length: pages }, (_, page) => ({
  id: String(page),
  animationTimeline: {
    version: 1,
    animations: Array.from({ length: effects }, (_, index) => ({
      id: String(index),
      target: { elementId: String(index) },
      timing: { trigger: together && index ? 'withPrevious' : 'click', duration: 300, delay: 0 },
      effect: { class: 'entrance' },
    })),
  },
}))

function trace(lib, slides, retain = false) {
  const player = new lib.PresentationPlayerController()
  player.load(slides)
  const actions = []
  let count = 0
  for (const [move, boundary] of [['next', 'end'], ['previous', 'start']]) {
    for (;;) {
      const action = player[move]()
      if (retain) actions.push(action)
      if (action.type === boundary) break
      count++
      if (count > 100000) throw Error('Playback did not terminate')
    }
  }
  return retain ? JSON.stringify(actions) : count
}

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
process.stdout.write(`Node ${process.version}, ${process.arch}, ${baseline} vs working tree. Controller only, milliseconds per round trip.\n`)
for (const [name, slides, rounds] of [
  ['100 pages x 10 clicks', deck(100, 10, false), 20],
  ['1 page x 2000 clicks', deck(1, 2000, false), 1],
  ['1 page x 1000 simultaneous effects', deck(1, 1000, true), 1],
]) {
  assert.equal(trace(after, slides, true), trace(before, slides, true))
  const expected = trace(before, slides)
  const time = lib => {
    const start = performance.now()
    for (let i = 0; i < rounds; i++) assert.equal(trace(lib, slides), expected)
    return (performance.now() - start) / rounds
  }
  const old = []
  const current = []
  for (let i = 0; i < 8; i++) {
    const [a, b] = i % 2 ? [time(before), time(after)] : [time(after), time(before)].reverse()
    if (i) {
      old.push(a)
      current.push(b)
    }
  }
  process.stdout.write(`${name} ${median(old).toFixed(3)} -> ${median(current).toFixed(3)} ${(median(old) / median(current)).toFixed(1)}x\n`)
}
