import assert from 'node:assert/strict'
import test from 'node:test'
import { SHAPE_LIST, SHAPE_PATH_FORMULAS } from '../configs/shapes'

test('new editable presets keep finite geometry throughout their handle ranges', () => {
  for (const key of [
    'roundMessage', 'chevronRight', 'chevronLeft', 'pentagonRight', 'pentagonLeft',
    'dartRight', 'dartLeft', 'star4', 'star5', 'star6', 'star8',
    'hexagon', 'hexagonVertical', 'octagon',
  ]) {
    const formula = SHAPE_PATH_FORMULAS[key]
    assert.ok(formula?.editable && formula.defaultValue && formula.range, key)
    const initial = formula.formula(240, 120, formula.defaultValue)
    assert.doesNotMatch(initial, /NaN|Infinity/, key)
    for (let index = 0; index < formula.range.length; index++) {
      const values = [...formula.defaultValue]
      values[index] = formula.range[index][0]
      const changed = formula.formula(240, 120, values)
      assert.doesNotMatch(changed, /NaN|Infinity/, key)
      assert.notEqual(changed, initial, key)
    }
  }
})

test('the existing PPTX arrow formulas remain assigned to the presets', () => {
  const presets = SHAPE_LIST.flatMap(group => group.children)
  for (const [shapeType, formula] of [
    ['upArrow', 'upArrow'], ['downArrow', 'downArrow'],
    ['leftArrow', 'leftArrow'], ['rightArrow', 'rightArrow'],
    ['upDownArrow', 'upDownArrow'], ['leftRightArrow', 'leftRightArrow'],
  ]) {
    const preset = presets.find(item => item.pptxShapeType === shapeType)
    assert.equal(preset?.pathFormula, formula)
    assert.ok(preset?.pathFormula && SHAPE_PATH_FORMULAS[preset.pathFormula])
  }
})
