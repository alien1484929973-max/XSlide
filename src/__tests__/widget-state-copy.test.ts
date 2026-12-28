import assert from 'node:assert/strict'
import test from 'node:test'
import type { PPTWidgetElement } from '../types/slides'
import { remapWidgetStateKeyForCopy } from '../utils/element'

const widget = (stateKey?: string): PPTWidgetElement => ({
  id: 'original', type: 'widget', widgetId: 'counter', widgetStateKey: stateKey,
  left: 0, top: 0, width: 100, height: 100, rotate: 0,
  widgetScroll: { mode: 'fit' },
})

test('widget copies isolate same-page state and preserve cross-page identity', () => {
  const samePage = widget('shared')
  remapWidgetStateKeyForCopy(samePage, 'copy', false)
  assert.equal(samePage.widgetStateKey, 'widget-state-copy')

  const anotherPage = widget('shared')
  remapWidgetStateKeyForCopy(anotherPage, 'copy', true)
  assert.equal(anotherPage.widgetStateKey, 'shared')

  const legacy = widget()
  remapWidgetStateKeyForCopy(legacy, 'copy', true)
  assert.equal(legacy.widgetStateKey, 'original')
})
