import { EditorState } from 'prosemirror-state'
import { nanoid } from 'nanoid'
import {
  calculateTableFormulas, formatTableFormulaValue, getHiddenTableCells, presentationTableText, readTableFormulaText,
  updateTableFormulaReferences, type TableFormulaStructureChange,
} from '@xslide/presentation-core'
import type { TableCell } from '@/types/slides'
import { parseTableText, serializeTableText, plainTextToTableHTML, setTableTextAttrs, type TableTextAttrs } from '@/utils/prosemirror/table'

export {
  TABLE_FORMULA_FUNCTIONS, calculateTableFormulas, formatTableFormulaValue, getHiddenTableCells,
  getTableCellAddress, isTableFormulaError, updateTableFormulaReferences,
  type TableFormulaError, type TableFormulaStructureChange, type TableFormulaValue,
} from '@xslide/presentation-core'

export const changeTableStructure = (data: TableCell[][], change: TableFormulaStructureChange) => {
  const { axis, index, remove } = change
  const isRow = axis === 'row'
  const count = isRow ? data.length : data[0]?.length
  if (!count || !Number.isInteger(index) || index < 0 || index > count || (remove && (count === 1 || index === count))) return data

  // 旧稿可能带有零跨度或超出边界的合并格。限制在原表内，避免插入后意外吞掉新行列。
  const validSpan = (size: number, limit: number) => Number.isInteger(size) && size > 0 ? Math.min(size, limit) : 1
  const cells = data.map((row, r) => row.map((cell, c) => ({
    ...cell, rowspan: validSpan(cell.rowspan, data.length - r), colspan: validSpan(cell.colspan, row.length - c),
  })))
  const hidden = getHiddenTableCells(cells)
  // PPTX 也会给合并区的占位格写入跨度，它们不能在区间缩小时成为第二个合并起点。
  cells.forEach((row, r) => row.forEach((cell, c) => {
    if (hidden.has(`${r}_${c}`)) cell.rowspan = cell.colspan = 1
  }))
  updateTableFormulaReferences(cells, change)

  const span = isRow ? 'rowspan' : 'colspan'
  cells.forEach((row, r) => row.forEach((anchor, c) => {
    if (hidden.has(`${r}_${c}`)) return
    const start = isRow ? r : c
    if (anchor[span] <= 1 || start > index || start + anchor[span] <= index) return
    if (start < index) anchor[span] += remove ? -1 : 1
    else if (remove) {
      // 删除合并区的首行或首列时，让紧邻的占位格接替原来的左上角。
      anchor[span]--
      if (isRow) cells[r + 1][c] = anchor
      else cells[r][c + 1] = anchor
    }
  }))

  const emptyCell = (): TableCell => ({ id: nanoid(10), text: '', rowspan: 1, colspan: 1 })
  if (isRow) {
    if (remove) cells.splice(index, 1)
    else cells.splice(index, 0, data[0].map(emptyCell))
  }
  else {
    for (const row of cells) {
      if (remove) row.splice(index, 1)
      else row.splice(index, 0, emptyCell())
    }
  }
  return cells
}

export const updateTableCellTextAttrs = (cell: TableCell, attrs: Partial<TableTextAttrs>) => {
  if (cell.formula !== undefined) {
    cell.style = { ...cell.style, ...attrs }
    return
  }
  const state = EditorState.create({ doc: parseTableText(cell.text) })
  cell.text = serializeTableText(state.apply(setTableTextAttrs(state, attrs, true)).doc)
  cell.style = { ...cell.style, ...attrs }
}

export const getTableFormulaResults = (data: TableCell[][]) =>
  calculateTableFormulas(data, source => readTableFormulaText(document, source))

// 结果只在显示时生成；源数据和历史记录中仅保存公式及样式。
export const getTableDisplayData = (data: TableCell[][]) => {
  const results = getTableFormulaResults(data)
  return data.map((row, r) => row.map((cell, c) => {
    if (cell.formula === undefined) {
      if (!/[<&]/.test(cell.text)) return cell
      return { ...cell, text: presentationTableText(document, cell.text).innerHTML }
    }
    return getTableFormulaResultCell(cell, formatTableFormulaValue(results.get(`${r}_${c}`) ?? null, cell.formulaDecimalPlaces))
  }))
}

const getTableFormulaResultCell = (cell: TableCell, text: string): TableCell => {
  const result = { ...cell, text: plainTextToTableHTML(text) }
  delete result.formula
  delete result.formulaDecimalPlaces
  updateTableCellTextAttrs(result, cell.style || {})
  return result
}
