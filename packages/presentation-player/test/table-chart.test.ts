import assert from 'node:assert/strict'
import test from 'node:test'
import { Window } from 'happy-dom'
import type { PlayerTableCell } from '../src/types'

test('standalone playback renders safe cell marks, formulas, spacing and ordered funnels', async () => {
  const window = new Window({ url: 'https://example.test/' })
  Object.assign(globalThis, {
    window, document: window.document, HTMLElement: window.HTMLElement, SVGElement: window.SVGElement,
    ResizeObserver: window.ResizeObserver, getComputedStyle: window.getComputedStyle.bind(window),
  })
  const host = document.createElement('div')
  Object.defineProperties(host, {
    clientWidth: { value: 1000 }, clientHeight: { value: 562.5 },
  })
  document.body.appendChild(host)
  const { createPresentationPlayer, getChartOption } = await import('../src/index')
  const cell = (text: string): PlayerTableCell => ({ text, colspan: 1, rowspan: 1 })
  const data = [[
    cell('<p><strong style="color: red; position: fixed" onclick="bad()">2</strong><script>bad()</script></p>'),
    cell('<p>3</p>'),
    { ...cell(''), formula: '=SUM(A1:B1)/2', formulaDecimalPlaces: 2, style: { lineHeight: 1.8 } },
    { ...cell(''), formula: '="<b>原样</b>"' },
  ]]
  const chartData = { labels: ['first', 'second'], legends: ['value'], series: [[2, 5]] }
  const option = getChartOption({ type: 'funnel', data: chartData, themeColors: ['#ff0'] })
  assert.ok(option && Array.isArray(option.series))
  const series = option.series[0]
  assert.ok(series.type === 'funnel')
  assert.equal(series.sort, 'none')
  assert.deepEqual(series.data, [{ name: 'first', value: 2 }, { name: 'second', value: 5 }])
  const player = createPresentationPlayer(host, {
    width: 1000, height: 562.5, slides: [{ id: 'one', elements: [
      { id: 'table', type: 'table', left: 0, top: 0, width: 500, height: 100, data, cellPadding: [1, 2, 3, 4] },
      { id: 'chart', type: 'chart', left: 0, top: 150, width: 500, height: 300, chartType: 'funnel', data: chartData, themeColors: ['#ff0'] },
    ] }],
  })
  try {
    const cells = host.querySelectorAll<HTMLElement>('.pptist-player-cell-text')
    assert.equal(cells[0].querySelector('strong')?.style.color, 'red')
    assert.equal(cells[0].querySelector('strong')?.style.position, '')
    assert.equal(cells[0].querySelector('[onclick],script'), null)
    assert.equal(cells[2].textContent, '2.50')
    assert.equal(cells[2].style.lineHeight, '1.8')
    assert.equal(cells[2].style.padding, '1px 2px 3px 4px')
    assert.equal(cells[3].textContent, '<b>原样</b>')
    assert.equal(cells[3].querySelector('b'), null)
    assert.ok(host.querySelector('.pptist-player-chart svg'))
  }
  finally {
    player.destroy()
    await window.happyDOM.abort()
  }
})
