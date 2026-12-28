import assert from 'node:assert/strict'
import test from 'node:test'
import {
  calculateTableFormulas,
  formatTableFormulaValue,
  getHiddenTableCells,
  updateTableFormulaReferences,
} from '../src/table'

const cell = (text = '', formula?: string) => ({ text, formula, colspan: 1, rowspan: 1 })

test('formulas keep display precision separate from calculations and exclude merged cells', () => {
  const data = [
    [{ ...cell('0.1'), colspan: 2 }, cell('100'), cell('', '=SUM(A1:B2)')],
    [cell('0.2'), cell(), cell('', '=IF(C1=0.3,C1/3,"fail")')],
  ]
  const before = JSON.stringify(data)
  const results = calculateTableFormulas(data)
  assert.deepEqual([...getHiddenTableCells(data)], ['0_1'])
  assert.equal(results.get('0_2'), 0.3)
  assert.equal(results.get('1_2'), 0.1)
  assert.equal(formatTableFormulaValue(results.get('1_2')!, 3), '0.100')
  assert.equal(formatTableFormulaValue(-1.005, 2), '-1.01')
  assert.equal(formatTableFormulaValue(0.125, 6), '0.125')
  assert.equal(JSON.stringify(data), before)
})

test('cycles, deleted references and division by zero stay visible', () => {
  const data = [[cell('', '=B1'), cell('', '=IFERROR(A1,42)'), cell('', '=Z200'), cell('', '=1/0'), cell('', '=IFERROR(D1,"无数据")')]]
  const results = calculateTableFormulas(data)
  assert.deepEqual(data[0].map((_, i) => formatTableFormulaValue(results.get('0_' + i)!)),
    ['#CYCLE!', '#CYCLE!', '#REF!', '#DIV/0!', '无数据'])
})

test('structural edits move formula addresses and preserve literals', () => {
  const data = [[cell('', '=IF(A1,SUM(B1:B2),"B1")')]]
  updateTableFormulaReferences(data, { axis: 'col', index: 1 })
  assert.equal(data[0][0].formula, '=IF(A1,SUM(C1:C2),"B1")')
  updateTableFormulaReferences(data, { axis: 'row', index: 0, remove: true })
  assert.equal(data[0][0].formula, '=IF(#REF!,SUM(C1:C1),"B1")')
})
