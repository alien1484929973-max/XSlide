import assert from 'node:assert/strict'
import test from 'node:test'
import type { PPTElement, PPTLineElement, PPTShapeElement } from '../types/slides'
import { detachMovedLineConnections, getShapeConnectionPoint, remapLineConnections, resolveLineConnections } from '../utils/element'

const shape = (id: string, left: number): PPTShapeElement => ({
  id, type: 'shape', left, top: 0, width: 100, height: 100, rotate: 0,
  viewBox: [100, 100], path: 'M0 0 H100 V100 H0 Z', fill: '#fff', fixedRatio: false,
})

const line = (): PPTLineElement => ({
  id: 'line', type: 'line', left: 100, top: 50, width: 2,
  start: [0, 0], end: [200, 0], style: 'solid', color: '#000', points: ['', ''],
  startBinding: { elementId: 'a', anchor: 'right' },
  endBinding: { elementId: 'b', anchor: 'left' },
  cubic: [[40, -20], [160, -20]],
})

const asLine = (elements: PPTElement[]) => elements.find(element => element.id === 'line') as PPTLineElement

test('connections follow shape geometry while keeping curve controls attached to their endpoints', () => {
  const original = line()
  const elements = resolveLineConnections([shape('a', 50), shape('b', 300), original])
  const connected = asLine(elements)
  assert.deepEqual([connected.left, connected.top, connected.start, connected.end], [150, 50, [0, 0], [150, 0]])
  assert.deepEqual(connected.cubic, [[40, -20], [110, -20]])
  assert.deepEqual(original.cubic, [[40, -20], [160, -20]])
  assert.deepEqual(getShapeConnectionPoint({ ...shape('a', 50), rotate: 90 }, 'right'), { x: 100, y: 100 })
})

test('moving lines alone detaches them; moving a shape in the batch preserves its endpoint', () => {
  const before = [shape('a', 0), shape('b', 300), line()]
  const movedLine = { ...line(), left: 120 }
  const detached = asLine(detachMovedLineConnections([before[0], before[1], movedLine], before))
  assert.equal(detached.startBinding, undefined)
  assert.equal(detached.endBinding, undefined)
  const together = asLine(detachMovedLineConnections([shape('a', 20), before[1], movedLine], before))
  assert.deepEqual(together.startBinding, { elementId: 'a', anchor: 'right' })
  assert.equal(together.endBinding, undefined)
})

test('copy remaps in-batch shape IDs and drops references to shapes not copied', () => {
  const copy = line()
  remapLineConnections(copy, { a: 'copy-a', line: 'copy-line' })
  assert.deepEqual(copy.startBinding, { elementId: 'copy-a', anchor: 'right' })
  assert.equal(copy.endBinding, undefined)
})

test('deleting a target detaches it without moving the endpoint', () => {
  const connected = asLine(resolveLineConnections([shape('b', 300), line()]))
  assert.equal(connected.startBinding, undefined)
  assert.equal(connected.left + connected.start[0], 100)
  assert.deepEqual(connected.endBinding, { elementId: 'b', anchor: 'left' })
})

test('invalid persisted connections are removed when loading an editable document', () => {
  const damaged = { ...line(), startBinding: null, endBinding: { elementId: 'missing', anchor: 'left' } } as unknown as PPTLineElement
  const repaired = asLine(resolveLineConnections([shape('a', 0), damaged]))
  assert.equal(repaired.startBinding, undefined)
  assert.equal(repaired.endBinding, undefined)
  assert.deepEqual([repaired.left, repaired.top, repaired.start, repaired.end], [100, 50, [0, 0], [200, 0]])
})
