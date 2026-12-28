import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import { Schema } from 'prosemirror-model'
import { AllSelection, EditorState, TextSelection, type Transaction } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { schemaMarks, schemaNodes } from '../utils/prosemirror/schema'
import { textBoxParagraph } from '../utils/prosemirror/schema/nodes'
import { setFontsize } from '../utils/prosemirror/commands/setFontsize'
import { replaceText } from '../utils/prosemirror/commands/replaceText'
import { getTableDisplayData } from '../utils/table'
import { getTextStyle } from '../views/components/element/TableElement/useTableStyle'
import { stepFontSize } from '../configs/font'

test('paragraph size, inline overrides and formatted replacement preserve independent text styles', () => {
  const schema = new Schema({ nodes: { ...schemaNodes, paragraph: textBoxParagraph }, marks: schemaMarks })
  const initial = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('文本', [schema.mark('strong')])]),
    schema.node('paragraph'),
  ])
  let state = EditorState.create({ doc: initial, selection: new AllSelection(initial) })
  state = state.apply(setFontsize(state.tr, '16px'))
  assert.equal(state.doc.child(1).attrs.fontsize, '16px')
  state = state.apply(setFontsize(state.tr.setSelection(TextSelection.create(state.doc, 1, 2)), '20px'))
  assert.equal(state.doc.child(0).attrs.fontsize, '16px')
  const view = {
    state,
    dispatch: (tr: Transaction) => {
      state = state.apply(tr)
    },
  } as EditorView
  replaceText(view, '\n保留格式')
  assert.equal(state.doc.child(1).attrs.fontsize, '16px')
  const marks = state.doc.child(1).child(0).marks
  assert.equal(schema.marks.fontsize.isInSet(marks)?.attrs.fontsize, '20px')
  assert.ok(schema.marks.strong.isInSet(marks))
  assert.equal(stepFontSize(6, false), 6)
  assert.equal(stepFontSize(15, true), 16)
  assert.equal(stepFontSize(16, true), 18)
})

test('table display data is isolated from editable source, formula results remain text', async () => {
  const window = new Window()
  Object.assign(globalThis, { window, document: window.document })
  try {
    const data = [[
      { id: 'a', text: '<p><strong>1.25</strong><script>bad()</script></p>', rowspan: 1, colspan: 1 },
      { id: 'b', text: '', formula: '=A1*2', formulaDecimalPlaces: 2, rowspan: 1, colspan: 1 },
      { id: 'c', text: '', formula: '="<em>text</em>"', rowspan: 1, colspan: 1 },
    ]]
    const original = JSON.stringify(data)
    const [a, b, c] = getTableDisplayData(data)[0]
    assert.equal(a.text, '<p><strong>1.25</strong></p>')
    assert.match(b.text, /2\.50/)
    assert.equal(b.formula, undefined)
    assert.match(c.text, /&lt;em&gt;text&lt;\/em&gt;/)
    assert.equal(JSON.stringify(data), original)
    assert.equal(getTextStyle(30).padding, '5px 5px 5px 5px')
    assert.equal(getTextStyle(30, { lineHeight: 1.2 }, [1, 0, 2, 4]).lineHeight, 1.2)
  }
  finally {
    await window.happyDOM.abort()
  }
})
