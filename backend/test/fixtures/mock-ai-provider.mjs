// Browser verification only. This is not a language model or a production provider.
import { createServer } from 'node:http'

const theme = {
  themeColors: ['#2563eb', '#16a34a', '#f59e0b', '#64748b', '#0f172a', '#94a3b8'],
  fontColor: '#172033', fontName: 'MiSans', backgroundColor: '#f8fafc',
  outline: { width: 2, color: '#2563eb', style: 'solid' },
  shadow: { h: 0, v: 3, blur: 12, color: 'rgba(15, 23, 42, .12)' },
}
const text = (id, content, left, top, width, height, size, color = '#172033', align = 'left') => ({
  id, type: 'text', left, top, width, height, rotate: 0,
  content: `<p style="text-align:${align}"><span style="font-size:${size}px">${content}</span></p>`,
  defaultFontName: 'MiSans', defaultColor: color, fixedHeight: true, vAlign: 'middle', lineHeight: 1.3,
})
const rect = (id, left, top, width, height, fill) => ({
  id, type: 'shape', left, top, width, height, rotate: 0,
  viewBox: [width, height], path: `M 0 0 L ${width} 0 L ${width} ${height} L 0 ${height} Z`, fill,
})
const slide = (id, title, number, items) => ({
  id, background: { type: 'solid', color: '#f8fafc' },
  elements: [
    rect(`${id}-bar`, 64, 56, 8, 46, '#2563eb'),
    text(`${id}-title`, title, 94, 48, 800, 64, 36),
    text(`${id}-number`, `0${number}`, 850, 52, 80, 46, 18, '#94a3b8', 'right'),
    ...items.flatMap((item, index) => {
      const left = 70 + index * 298
      return [
        rect(`${id}-panel-${index}`, left, 158, 268, 292, index === 1 ? '#eff6ff' : '#ffffff'),
        text(`${id}-item-${index}`, item[0], left + 24, 184, 220, 48, 24, '#2563eb'),
        text(`${id}-copy-${index}`, item[1], left + 24, 252, 220, 144, 18, '#475569'),
      ]
    }),
    text(`${id}-footer`, '小学信息科技 · AI 辅助创作演示', 70, 500, 550, 28, 13, '#94a3b8'),
  ],
})

const handle = async req => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const { messages } = JSON.parse(raw)
  const task = JSON.parse(messages[1].content)
  if (task.instruction.includes('延迟测试')) await new Promise(done => setTimeout(done, 60_000))
  let result
  if (task.action === 'create') {
    const pages = [
      ['cover', '认识人工智能', [['观察', '找出生活中会“学习”的工具。'], ['提问', '它怎样帮助我们作出判断？'], ['目标', '能说出输入、处理与输出。']]],
      ['practice', '从观察到判断', [['输入', '文字、声音或图像信息。'], ['处理', '模型从数据中寻找规律。'], ['输出', '比较结果，保留自己的判断。']]],
      ['summary', '课堂实践', [['试一试', '向 AI 提出同一个问题。'], ['比一比', '记录两次回答的不同。'], ['想一想', '哪些内容还需要核实？']]],
      ['evidence', '记录你的证据', [['问题', '我究竟想验证什么？'], ['记录', '保留提示词和回答。'], ['证据', '用可靠来源交叉核实。']]],
      ['revise', '修改再试一次', [['发现', '回答哪里不够准确？'], ['修改', '补充条件和判断标准。'], ['比较', '新回答有哪些进步？']]],
      ['exit', '带走一个问题', [['回顾', '我学会了怎样提问？'], ['判断', '哪些结果不能直接相信？'], ['延伸', '下一次准备研究什么？']]],
    ]
    const slideCount = Math.min(6, Math.max(3, task.context.requirements?.slideCount || 3))
    if (task.instruction.includes('溢出测试')) pages[0][1] = '这是一个故意过长用于验证文字溢出检测的标题'
    result = {
      action: 'create', summary: `已生成 ${slideCount} 页课堂演示，可逐页预览。`,
      content: {
        schemaVersion: 5, title: '认识人工智能 · 课堂演示', width: 1000, height: 562.5, theme,
        slides: pages.slice(0, slideCount).map(([id, title, items], index) => slide(id, title, index + 1, items)),
        lastSlideIndex: 0,
      },
    }
  }
  else {
    const target = task.context.slide.elements.find(element => element.type === 'text')
    result = {
      action: 'edit', summary: '已精简当前页标题，并增加一条可编辑的课堂提示。',
      operations: [
        ...(target ? [{ type: 'element.update', slideId: task.context.slide.id, elementId: target.id, props: { content: '<p><span style="font-size:36px">认识人工智能</span></p>' } }] : []),
        { type: 'element.add', slideId: task.context.slide.id, element: text(`ai-note-${Date.now()}`, '先观察，再判断。', 70, 460, 500, 42, 18, '#2563eb') },
      ],
    }
  }
  return { choices: [{ message: { content: JSON.stringify(result) } }] }
}

const server = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  handle(req).then(body => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }).catch(() => res.writeHead(500).end())
})
server.listen(5198, '127.0.0.1', () => process.stdout.write('Mock AI provider: http://127.0.0.1:5198/v1\n'))
