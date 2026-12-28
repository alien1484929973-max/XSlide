# xslide-presentation-player

XSlide 的框架无关浏览器播放器。运行时只使用普通 DOM、TypeScript、Web Animations API 和内置的 ECharts SVG 图表适配层，不依赖 Vue，也不需要 iframe。

当前仓库版本：`0.3.0`（待发布）。XSlide 自身的桌面放映、演讲者视图、观众窗口和移动播放路径使用该播放器；编辑器从包的 `exports` 加载构建后的 `dist`。

## 安装

发布到 npm 后可从官方注册表安装：

```bash
npm install xslide-presentation-player@0.3.0
```

构建并部署离线包后，也可校验 `SHA256SUMS.txt` 并从本地安装：

```bash
npm install ./xslide-presentation-player-0.3.0.tgz
```

## 使用

```ts
import { createPresentationPlayer } from 'xslide-presentation-player'

const player = createPresentationPlayer(
  document.querySelector<HTMLElement>('#ppt')!,
  presentationDocument,
  {
    keyboard: true,
    keyboardScope: 'document',
    wheel: true,
    clickToAdvance: true,
    fit: 'contain',
    onStateChange: state => console.log(state.slideIndex, state.stepIndex),
  },
)

await player.next()       // 先播放当前动画步骤，再翻页
await player.previous()
player.goTo(3)
player.goToStep(3, 2)     // 恢复观众窗口/持久化的动画游标
player.resize()
player.destroy()
```

也可以直接传入 JSON 文本；选择本项目导出的 PPTX 或本地 JSON 文件时使用同一个异步读取入口：

```ts
import {
  createPresentationPlayer,
  readPlayerDocument,
} from 'xslide-presentation-player'

const playerFromText = createPresentationPlayer(container, jsonText)

const file = document.querySelector<HTMLInputElement>('#presentation-file')!.files![0]
const documentFromFile = await readPlayerDocument(file)
const playerFromFile = createPresentationPlayer(container, documentFromFile)
```

`.xslide` 原稿可以直接通过 `readPlayerDocument()` 打开。旧 `.pptist` 文件请先在编辑器中导入。播放器可以读取旧版 `pptist/presentation.json`，旧播放器不能直接提取新版路径。

标准版导出的 PPTX 保持标准 PowerPoint 内容，并在包内的 `xslide/presentation.json` 保存完整网页播放文稿。PowerPoint 使用静态 widget poster/占位图；播放器从同一个 PPTX 提取源文稿并恢复交互组件。未包含该 part 的第三方 PPTX 需要先通过编辑器导入和重新导出。

容器必须有可计算的宽高：

```css
#ppt { width: 100%; height: 100vh; }
```

相同 API 可直接在 Vue、React、Svelte 和原生页面中使用。框架组件只负责持有 DOM 容器并在卸载时调用 `destroy()`。

默认从第一张可见页开始，前后翻页和 Home / End 跳过隐藏页。索引始终指向原文稿页序，从 0 开始。可用 `startIndex` 或 `goTo(index)` 指定隐藏页。所有页都隐藏时，加载必须显式传入起始页。

可选的 `onNavigationStart` 在导航执行前通知同一场放映的镜像窗口。参数 `PlayerNavigation` 含 `type` 和起始状态 `from`，类型为 `next`、`previous` 或带目标 `slideIndex` 的 `goTo`。`play()` 按 `next` 处理。`load()`、`goToStep()` 和滚轮抢占时提交当前步骤不会发出新导航。以 `onStateChange` 校准最终位置，恢复进度和重播动画时避免重复提交课堂记录。

## 文稿和兼容性

播放器直接读取 XSlide 文稿 schema，接受无 `schemaVersion` 的旧数据以及版本 1 至当前版本 6。未来未知版本会明确报错，避免静默错误渲染。

表格支持可选的逐行最小高度 `rowHeights`；旧表格回退到 `cellMinHeight`。线条的可选
形状绑定供编辑器使用，播放器校验绑定并渲染已保存的几何坐标。

```ts
import {
  assertPlayerDocument,
  analyzePresentationCompatibility,
} from 'xslide-presentation-player'

const document = assertPlayerDocument(JSON.parse(source))
const report = analyzePresentationCompatibility(document)
```

未注册或版本不兼容的 widget 若有 `poster`，播放器会在宿主资源策略允许时显示静态海报，并保留 `onWidgetIssue` 的阻塞诊断。海报只用于预览，不挂载业务实现，也不使需求检查变为兼容；正常注册的组件不加载回退海报。资源策略拒绝的海报不会加载。

## 链接媒体与可移植性

JSON 只保存媒体地址，不会把远程文件打入 npm 包。交付 JSON 前可执行资源审计：

```ts
import {
  analyzePresentationResources,
  parsePlayerDocument,
} from 'xslide-presentation-player'

const document = parsePlayerDocument(jsonText)
const resources = analyzePresentationResources(document)
if (!resources.portable) {
  console.error(resources.issues)
}
```

- 推荐图片、音频、视频、poster、背景和图案使用长期有效的绝对 HTTPS 地址。
- `blob:` 只在创建它的页面会话内有效，默认被标记为 blocking，不能作为可交付 JSON 的依赖。
- `data:` 可以播放且自包含；若业务要求“全部为链接”，审计时传入 `{ allowDataUrls: false }` 将其标记为 blocking。
- 相对地址在另一个站点没有稳定含义。若 JSON 与媒体保持固定相对目录，播放器传入 `resourceBaseUrl`，审计传入相同的 `baseUrl`：

```ts
const baseUrl = 'https://cdn.example.com/decks/demo/document.json'
const report = analyzePresentationResources(document, { baseUrl })
const player = createPresentationPlayer(container, document, { resourceBaseUrl: baseUrl })
```

静态审计验证地址形态和必填字段，不会跨域探测远程服务是否在线。资源服务器仍需保证 URL 长期有效，并为音视频返回正确 MIME；需要截图、导出或 canvas 读取的图片还需正确 CORS 响应头。

内置渲染覆盖文本富文本与字体、全部图片裁剪/滤镜/蒙版/翻转/阴影、形状、线条、表格、八类图表、LaTeX、视频、音频、组合及链接。动画读取新版 `animationTimeline` 并兼容旧版 `animations`，支持单击/同时/之后触发、段落和字符目标、运动路径、擦除、页面切换及 Morph。

未知元素会由兼容性审计标为 blocking，也可以通过 `renderers` 提供正式适配器：

```ts
createPresentationPlayer(container, document, {
  renderers: {
    privateWidget({ element, container }) {
      const node = container.ownerDocument.createElement('div')
      node.textContent = String(element.customData?.title || '')
      return node
    },
  },
})
```

同源网页组件使用 `widgets` 注册表。编辑器填写友好名称并自动生成持久化组件 ID；宿主先检查文稿需求，再优先按精确 ID 注册真实 Vue、React、Canvas 或原生 DOM 实现：

```ts
import {
  createPresentationPlayer,
  definePresentationWidget,
  inspectPresentationRequirements,
} from 'xslide-presentation-player'

const requirements = inspectPresentationRequirements(document)
const widgets = Object.fromEntries(requirements.requirements.map(requirement => [
  requirement.widgetId,
  definePresentationWidget({
    id: requirement.widgetId,
    render(context) {
      const name = requirement.occurrences[0]?.name
      const handle = mountWidget(name, context.content, context.props)
      context.onCleanup(() => handle.unmount())
    },
  }),
]))
createPresentationPlayer(container, document, { widgets, wheel: true })
```

`inspectPresentationRequirements()` 按自动 ID 汇总组件；occurrence 会返回友好名称、页码、元素 ID、位置、尺寸、滚动/滚动条/边界策略和出现动画。编辑器新建组件默认 `eager + fit + contain + hidden`：页面载入即挂载，内容受元素宽高限制，组件区域内的滚轮不触发翻页。插入时可开启 `document` 长页面滚动、显示滚动条和边界 `handoff`；鼠标移出组件区域后播放器照常翻页。`internal`、版本约束和 `onReveal` 等高级字段继续兼容外部生成器和已有文稿。

网页组件可使用整体动画，也可在编辑器动画的“内部目标”中填写部件名称。宿主应在 `render` 返回前同步创建带有对应 `data-xslide-widget-part` 属性的稳定 HTML 节点；`inspectPresentationRequirements()` 的 occurrence 中 `animationParts` 列出所需名称。播放器按同一时间线控制部件，未找到时通过 `onWidgetIssue` 报告 `missing-animation-part`，不会误操作组件整体。使用部件动画时，即便配置了 `onReveal` 也会提前挂载，以设置初始隐藏状态。Canvas、Shadow DOM、跨源 iframe 和异步创建的内部节点需由宿主提供稳定 HTML 容器；任意自定义关键帧不由编辑器生成。普通 PPTX 中组件会静态化，网页文稿保存在 PPTX 内供播放器读取。

组件可在 `render` 中用 `getState()` / `setState(value)` 按 `stateKey` 读写交互状态，并通过 `onPlaybackChange` 接收动画步骤开始或游标恢复通知，自行实现 Canvas、SVG 等内部动画。后退和跳步会重建组件；默认运行时状态跨页保留，但加载新文稿或销毁播放器后重置。需要跨实例保存时，可传入同步 `widgetStateStore`；宿主负责隔离、序列化和同步。动画游标不会回滚业务状态，组件须在交互发生时保存并在恢复通知时重建画面。详细示例和边界见仓库的 `docs/presentation-player-usage.md`。

## 不可信内容与外部资源

XSlide 富文本是 HTML。默认行为用于可信的编辑器自产数据；外部或用户上传文稿必须传入 HTML 清理函数，例如 DOMPurify：

```ts
import DOMPurify from 'dompurify'

createPresentationPlayer(container, document, {
  sanitizeHtml: html => DOMPurify.sanitize(html),
  resolveResourceUrl(url, kind) {
    const parsed = new URL(url, location.href)
    if (!['https:', 'data:', 'blob:'].includes(parsed.protocol)) return null
    if (kind === 'link' && parsed.origin !== location.origin) return null
    return parsed.href
  },
})
```

`sanitizeHtml` 也应限制富文本内的图片、样式和链接；`resolveResourceUrl` 会另外检查页面背景、图片、图案、音视频、poster 和元素链接，返回 `null` 即拒绝加载。

字体由宿主页面通过 CSS/`@font-face` 加载。缺失字体按浏览器字体栈回退；远程字体、图片和媒体需要资源服务器提供正确的 CORS、MIME 和缓存头。浏览器的自动播放策略可能阻止未经过用户操作的音视频播放，这是正常的平台限制。

## 构建、类型和许可

```bash
npm run test
npm run build
npm run verify
npm run verify:consumer
npm pack --dry-run
```

`verify` 直接导入 `dist`，用 JSON 和 DOM 完成构建产物冒烟；`verify:consumer` 生成 tarball、安装到临时空项目并从包名导入，避免工作区路径掩盖缺文件或错误 `exports`。包提供 ESM 产物和完整 TypeScript 声明。ECharts 与 tinycolor2 是普通运行时依赖，发布产物不包含 Vue runtime。版本遵循 SemVer：`0.1.0` 后破坏性公共 API 变更只进入新的次版本/主版本。

本包是 XSlide 项目的一部分，使用 `AGPL-3.0-only` 许可证。通过网络向用户提供修改版本时，请履行 AGPL 对应源码义务；闭源商业集成前应自行确认许可要求。
