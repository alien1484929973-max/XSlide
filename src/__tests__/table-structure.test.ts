import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import type { TableCell } from '../types/slides'
import { calculateTableFormulas, changeTableStructure, getHiddenTableCells, getTableDisplayData } from '../utils/table'

const table = (rows = 3, cols = 3): TableCell[][] => Array.from({ length: rows }, (_, r) =>
  Array.from({ length: cols }, (_, c) => ({ id: `${r}_${c}`, text: '1', rowspan: 1, colspan: 1 })))

test('deleting a row with a horizontal merge or a column with a vertical merge leaves neighbours unchanged', () => {
  for (const axis of ['row', 'col'] as const) {
    const cells = table()
    if (axis === 'row') cells[1][0].colspan = 2
    else cells[0][1].rowspan = 2
    const next = changeTableStructure(cells, { axis, index: 1, remove: true })
    assert.equal(next.flat().length, 6)
    assert.ok(next.flat().every(cell => cell.rowspan === 1 && cell.colspan === 1))
    assert.equal(getHiddenTableCells(next).size, 0)
  }
})

test('only merges straddling an insertion grow, and the inverse deletion restores the original table', () => {
  const cells = table(4, 4)
  Object.assign(cells[1][1], { rowspan: 2, colspan: 2, text: '5' })
  Object.assign(cells[3][3], { formula: '=SUM(B2:C3)' })
  const original = JSON.stringify(cells)
  for (const axis of ['row', 'col'] as const) {
    for (const index of [0, 1, 2, 3, 4]) {
      const next = changeTableStructure(cells, { axis, index })
      const anchor = next.flat().find(cell => cell.id === '1_1')!
      assert.equal(anchor.rowspan, axis === 'row' && index === 2 ? 3 : 2)
      assert.equal(anchor.colspan, axis === 'col' && index === 2 ? 3 : 2)
      assert.equal(getHiddenTableCells(next).size, index === 2 ? 5 : 3)
      assert.equal(new Set(next.flat().map(cell => cell.id)).size, 20)
      const sum = next.flat().find(cell => cell.id === '3_3')!
      assert.equal(sum.formula, axis === 'row'
        ? ['=SUM(B3:C4)', '=SUM(B3:C4)', '=SUM(B2:C4)', '=SUM(B2:C3)', '=SUM(B2:C3)'][index]
        : ['=SUM(C2:D3)', '=SUM(C2:D3)', '=SUM(B2:D3)', '=SUM(B2:C3)', '=SUM(B2:C3)'][index])
      const restored = changeTableStructure(next, { axis, index, remove: true })
      assert.deepEqual(restored, cells)
    }
  }
  assert.equal(JSON.stringify(cells), original)
})

test('a surviving merge retains its anchor and updated formula even when the first row and column are deleted', () => {
  const cells = table()
  Object.assign(cells[0][0], { rowspan: 2, colspan: 2, text: '', formula: '=C3', formulaDecimalPlaces: 2, style: { bold: true } })
  cells[0][1].rowspan = 2
  cells[1][0].colspan = 2
  cells[2][2].text = '17'
  const noFirstRow = changeTableStructure(cells, { axis: 'row', index: 0, remove: true })
  assert.deepEqual(noFirstRow[0][0], { ...cells[0][0], rowspan: 1, formula: '=C2' })
  assert.deepEqual([...getHiddenTableCells(noFirstRow)], ['0_1'])
  const next = changeTableStructure(noFirstRow, { axis: 'col', index: 0, remove: true })
  assert.deepEqual(next[0][0], { ...cells[0][0], rowspan: 1, colspan: 1, formula: '=B2' })
  assert.equal(calculateTableFormulas(next).get('0_0'), 17)
  assert.equal(getHiddenTableCells(next).size, 0)
})

test('invalid edits and deletion of the last row or column leave the source intact', () => {
  const cells = table(1, 1)
  for (const axis of ['row', 'col'] as const) {
    for (const index of [-1, 0, 1, 2]) assert.equal(changeTableStructure(cells, { axis, index, remove: true }), cells)
    assert.equal(changeTableStructure(cells, { axis, index: 2 }), cells)
  }
})

test('editor and player agree on visible values and spans after inserting and deleting through a merge', async () => {
  const window = new Window({ url: 'https://example.test/' })
  Object.assign(globalThis, {
    window, document: window.document, HTMLElement: window.HTMLElement, SVGElement: window.SVGElement,
    ResizeObserver: window.ResizeObserver, getComputedStyle: window.getComputedStyle.bind(window),
  })
  const { createPresentationPlayer } = await import('../../packages/presentation-player/src/index')
  const source = table()
  Object.assign(source[0][0], { text: '7', rowspan: 2, colspan: 2 })
  Object.assign(source[2][2], { text: '', formula: '=SUM(A1:B2)', formulaDecimalPlaces: 2 })
  const inserted = changeTableStructure(source, { axis: 'col', index: 1 })
  const data = changeTableStructure(inserted, { axis: 'row', index: 1, remove: true })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5, slides: [{ id: 's', elements: [
      { id: 't', type: 'table', width: 500, height: 120, left: 0, top: 0, data },
    ] }],
  })
  try {
    const rendered = [...host.querySelectorAll('td')]
    const hidden = getHiddenTableCells(data)
    const editor = getTableDisplayData(data).flatMap((row, r) => row.filter((_, c) => !hidden.has(`${r}_${c}`)))
    assert.equal(rendered.length, 6)
    assert.equal(rendered[0].colSpan, 3)
    assert.equal(rendered[5].textContent, '7.00')
    assert.deepEqual(rendered.map(cell => [cell.rowSpan, cell.colSpan, cell.textContent]), editor.map(cell => {
      const text = document.createElement('div')
      text.innerHTML = cell.text
      return [cell.rowspan, cell.colspan, text.textContent]
    }))
  }
  finally {
    player.destroy()
    await window.happyDOM.abort()
  }
})
