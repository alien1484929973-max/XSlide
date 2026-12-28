/** Resolve an optional per-row minimum without changing legacy table geometry. */
export const presentationTableRowHeight = (
  rowHeights: readonly number[] | undefined,
  rowIndex: number,
  cellMinHeight: number,
) => {
  const minimum = Number.isFinite(cellMinHeight) && cellMinHeight > 0 ? cellMinHeight : 20
  const height = rowHeights?.[rowIndex]
  return typeof height === 'number' && Number.isFinite(height) && height > 0
    ? Math.max(height, minimum)
    : minimum
}

/** Preserve different PPTX row heights even when the first row is not shortest. */
export const presentationTableHeightsFromPptx = (heights: readonly number[], rowCount: number, ratio: number) => {
  const converted = heights.slice(0, rowCount).map(height => height * ratio)
  const valid = converted.filter(height => Number.isFinite(height) && height > 0)
  const cellMinHeight = valid.length ? Math.min(...valid) : 36
  const rowHeights = Array.from({ length: rowCount }, (_, index) =>
    presentationTableRowHeight(converted, index, cellMinHeight))
  return { cellMinHeight, rowHeights }
}
