# XSlide 播放器依赖使用指南

适用包：本仓库待发布的 `xslide-presentation-player@0.3.0`。该包是框架无关的 ESM 浏览器播放器，可在 Vue、React、Svelte 或原生页面中播放 XSlide JSON 文稿，不需要 iframe，也不依赖 Vue runtime。

需要用课件控制课堂时，参考[课堂课件接入审读](./classroom-presentation-review.md)。
课程活动、权限、跨设备同步和学习成果由宿主实现，播放器的游标与 widget 状态不自动完成这些工作。

## 同源网页组件

同一网站内的业务组件使用 `type: 'widget'`，不需要把整页塞进 iframe。编辑器插入时填写友好名称，系统自动生成持久化的 `widgetId` 和 state key。消费项目先检查文稿需求，再用精确 `widgetId` 注册真正的框架组件；友好名称用于选择业务实现和人工识别：

```ts
const requirements = inspectPresentationRequirements(presentation)
const widgets = Object.fromEntries(requirements.requirements.map(requirement => [
  requirement.widgetId,
  definePresentationWidget({
    id: requirement.widgetId,
    render({ content, props, stateKey, onCleanup }) {
      const name = requirement.occurrences[0]?.name
      const app = createApp(widgetComponents[name || ''], { ...props, stateKey })
      app.mount(content)
      onCleanup(() => app.unmount())
    },
  }),
]))
const player = createPresentationPlayer(host, presentation, { widgets })
```

`inspectPresentationRequirements()` 按 `widgetId` 汇总需求；每个 occurrence 返回友好 `name`、页码、元素 ID、尺寸、滚动模式、滚动条策略、边界策略和动画出现时机。`widgetId` 是机器契约，`elementId` 是文稿内部实例位置，`name` 是面向人的业务标签。版本要求和延迟挂载等协议字段仍保留给外部生成器及高级接入。

组件未注册或版本不兼容时，播放器继续通过 `onWidgetIssue` 报告阻塞问题；若文稿提供 `poster` 且宿主资源策略允许，会显示保留比例的静态海报。海报不挂载组件、不提供业务交互，也不使需求检查变为兼容；被资源策略拒绝的海报不会加载。独立预览可据此查看布局，正式课堂仍须注册匹配的实现。

### 整体和内部动画

选中网页组件并添加动画后，“内部目标”留空时作用于整个组件；填写名称时作用于宿主组件公开的对应部件。多条动画可分别设置入场、强调、退场、顺序与触发方式。宿主在 `render` 返回前同步创建稳定的 HTML 节点，并为节点设置相同名称：

```ts
definePresentationWidget({
  id: 'dashboard',
  render({ content }) {
    const title = content.ownerDocument.createElement('h2')
    title.dataset.xslideWidgetPart = 'title'
    title.textContent = '课程标题'
    content.appendChild(title)
  },
})
```

`inspectPresentationRequirements()` 的 occurrence 中 `animationParts` 列出所需名称。可以有多个同名 HTML 节点，它们会一起播放；名称未找到时 `onWidgetIssue` 接收 `missing-animation-part`，整个组件不会被误隐藏。部件动画要求节点同步存在且在放映期间保持稳定；有部件动画时 `onReveal` 会改为提前挂载，以便设置初始状态。Canvas 绘制内容、跨源 iframe、Shadow DOM 和异步创建的节点不能直接作为部件目标，宿主应提供稳定的 HTML 容器。编辑器自身没有宿主组件的内容，内部效果需在注册该组件的放映网站验证。当前可使用编辑器已有的动画效果，任意自定义关键帧不由此协议生成。

### 交互状态和自定义动画

组件的业务状态与动画游标相互独立。`getState()` / `setState(value)` 以 `stateKey` 保存交互结果；在状态变化时立即写入，不要等卸载时才保存。默认状态只存在于当前播放器实例，后退、跳步及切页重挂载会保留，`load()` 新文稿或销毁实例会重置；组件需要跨页共享时应使用相同的 `widgetStateKey`，独立实例应使用不同 key。页面切换时旧组件可能仍在执行转场，其离页后的写入会被忽略。

`onPlaybackChange` 订阅核心编译后的步骤：注册时立即收到 `reason: 'restore'` 和当前 `stepIndex`，用于无动画地重建画面；正常前进、自动步骤开始时收到 `reason: 'advance'`、步骤编号及 `animationIds`。步骤编号是已应用或正在开始的步骤数，从 0 开始。后退、跳步和滚轮抢占会重挂载并收到 `restore`，不会补发沿途事件；宿主应根据游标直接恢复确定状态，并在重建或卸载时取消自己启动的动画。它是步骤通知，不保证对组件私有动画的完成、暂停或精确时间进行同步。

```ts
const dashboard = definePresentationWidget({
  id: 'dashboard',
  render({ content, getState, setState, onPlaybackChange, onCleanup }) {
    let count = getState<number>() ?? 0
    const button = content.ownerDocument.createElement('button')
    const showCount = () => { button.textContent = `选择次数：${count}` }
    button.onclick = () => {
      count += 1
      setState(count)
      showCount()
    }
    showCount()
    content.appendChild(button)

    let animation: Animation | undefined
    onPlaybackChange(event => {
      animation?.cancel()
      // restore 时直接呈现游标对应的状态；advance 时可自行播放 Canvas、SVG 等动画。
      button.style.opacity = event.stepIndex > 0 ? '1' : '.5'
      if (event.reason === 'advance' && event.animationIds.includes('reveal-count')) {
        animation = button.animate([{ transform: 'scale(.8)' }, { transform: 'scale(1)' }], 300)
      }
    })
    onCleanup(() => animation?.cancel())
  },
})
```

宿主可传入同步的 `widgetStateStore: { get(key), set(key, value) }` 以跨播放器实例保存或共享状态；宿主负责文稿与用户隔离、序列化、持久化和跨窗口同步。同一 key 在同一存储中表示同一份业务数据；播放器不会深拷贝值或自动通知同时挂载的另一组件，建议写入不可变快照。编辑器同页复制和模板新建生成独立 key，跨页复制保留 key；外部生成文稿应自行设置。状态不会写入文稿/PPTX，`goToStep()` 只恢复动画游标，不会回滚业务数据。

`eager` 会在入场动画前挂载；新建组件固定使用该默认值。没有部件动画时，`onReveal` 可由外部文稿生成器设置，适合明确需要延迟创建的重型图表或 WebGL。

- `fit`：按 intrinsic size 居中等比缩放到元素矩形，不滚动。
- `internal`：组件占满固定视口，超出内容在内部滚动。
- `document`：内容形成长页面，仍被幻灯片元素矩形裁切；可用 `intrinsicHeight` 声明最小内容高度。
- `contain`：到滚动边界后仍拦截手势。
- `handoff`：到边界后将后续规范化手势交给播放器翻页。
- `hidden`：隐藏滚动条但保留滚轮、触摸和键盘滚动。
- `auto`：使用浏览器滚动条。

编辑器新建组件默认使用 `fit + contain + hidden`，内容受元素宽高限制，鼠标位于组件区域时不会触发播放器翻页。开启“允许长页面滚动”后改用 `document`，滚动条仍默认隐藏；只有进一步开启“滚动到边界后允许翻页”才使用 `handoff`。鼠标移出组件区域后，播放器照常接管滚轮翻页。

播放器会沿事件目标向上识别组件内部原生的 `overflow: auto/scroll` 容器；只要该容器仍可滚动，
滚轮就不会进入幻灯片翻页手势。

## 1. 获取和校验

Node.js 要求 `>=18`。统一构建会生成带版本号的离线包：

```text
/downloads/xslide-presentation-player-0.3.0.tgz
/downloads/SHA256SUMS.txt
```

下载后先校验 SHA-256，再安装本地文件：

```bash
npm install ./xslide-presentation-player-0.3.0.tgz
```

也可以直接使用完整官网下载地址安装：

```bash
npm install https://<你的部署域名>/downloads/xslide-presentation-player-0.3.0.tgz
```

若该版本已通过发布工作流推送到 npm，也可使用
`npm install xslide-presentation-player@0.3.0`。注册表是否可用取决于发布状态；离线包和
`SHA256SUMS.txt` 始终以当前部署的 `/downloads/` 为准。

## 2. 最小接入

页面必须给播放器容器一个可计算的宽高：

```html
<div id="ppt"></div>
<style>
  #ppt { width: 100%; height: 100vh; }
</style>
```

创建播放器并在不再使用时销毁：

```ts
import { createPresentationPlayer } from 'xslide-presentation-player'

const container = document.querySelector<HTMLElement>('#ppt')!
const player = createPresentationPlayer(container, presentationDocument, {
  keyboard: true,
  clickToAdvance: true,
  fit: 'contain',
  onStateChange: state => {
    console.log(state.slideIndex, state.stepIndex)
  },
})

await player.next()
await player.previous()
player.goTo(3)
player.goToStep(3, 2)
player.resize()

// 页面或组件卸载时执行
player.destroy()
```

在 Vue/React/Svelte 中，组件只需要持有容器元素，并在卸载生命周期调用 `destroy()`。不要同时对同一容器创建多个播放器实例。

默认从第一张可见页开始，前后翻页和 Home / End 跳过隐藏页。索引始终指向原文稿页序，从 0 开始。可用 `startIndex` 或 `goTo(index)` 指定隐藏页。所有页都隐藏时，加载必须显式传入起始页。

可选的 `onNavigationStart` 在导航执行前通知同一场放映的镜像窗口。参数 `PlayerNavigation` 含 `type` 和起始状态 `from`，类型为 `next`、`previous` 或带目标 `slideIndex` 的 `goTo`。`play()` 按 `next` 处理。`load()`、`goToStep()` 和滚轮抢占时提交当前步骤不会发出新导航。以 `onStateChange` 校准最终位置，恢复进度和重播动画时避免重复提交课堂记录。

## 3. 读取与验证 PPTX/JSON

播放器接受对象、`.xslide`、JSON 文本，以及由本项目导出的标准版 PPTX。新路径优先，缺失时兼容旧路径 `pptist/presentation.json`。旧 `.pptist` 文件通过编辑器导入。本地文件、`Blob`、`Response` 或二进制数据使用统一读取入口：

```ts
import {
  analyzePresentationCompatibility,
  analyzePresentationResources,
  createPresentationPlayer,
  readPlayerDocument,
} from 'xslide-presentation-player'

const file = document.querySelector<HTMLInputElement>('#presentation-file')!.files![0]
const document = await readPlayerDocument(file)

const compatibility = analyzePresentationCompatibility(document)
const resources = analyzePresentationResources(document)
if (!compatibility.compatible || !resources.portable) {
  throw new Error('文稿包含当前播放器无法安全交付的内容')
}

const player = createPresentationPlayer(container, document)
```

标准版 PPTX 在 PowerPoint 中按标准格式播放，网页组件显示 poster 或占位图；同一文件内部的 `xslide/presentation.json` 保存完整网页播放源。NPM 播放器提取该文稿后，`inspectPresentationRequirements()` 即可获得所有 `widgetId` 和 occurrence，再挂载真实网页组件。第三方普通 PPTX 不含此 part，不能被播放器直接当作 XSlide 文稿读取，需要先在编辑器中导入并重新导出。

播放器接受无 `schemaVersion` 的旧文稿及版本 1 至当前版本 6；未知未来版本会报错。未知元素属于阻断问题，未知导入转场会使用稳定的淡入回退。

表格可按行保存最小高度；旧数据继续使用统一的 `cellMinHeight`。线条连接关系供编辑器
随动使用，播放器渲染文稿中保存的端点坐标。PPTX 的 PowerPoint 原生对象只包含静态线条，
而其中嵌入的 XSlide 文稿保留连接关系。

## 4. 媒体资源

- 生产文稿优先使用长期有效的绝对 HTTPS 地址。
- `blob:` 只在创建它的浏览器会话内有效，不能用于交付。
- 相对 URL 必须同时设置 `resourceBaseUrl`，否则换站点后无法解析。
- 图片、字体和音视频服务器需要返回正确的 CORS、MIME、缓存头；音视频还应支持 Range 请求。

```ts
const documentUrl = 'https://cdn.example.com/decks/demo/document.json'
const document = await readPlayerDocument(await fetch(documentUrl))
const report = analyzePresentationResources(document, { baseUrl: documentUrl })
const player = createPresentationPlayer(container, document, {
  resourceBaseUrl: documentUrl,
})
```

## 5. 不可信文稿

外部或用户上传的富文本必须由宿主清理，并限制可加载的 URL：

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

## 6. 常见问题

- **画面空白或尺寸为 0**：确认容器及父级有明确宽高，布局变化后调用 `resize()`。
- **视频无法自动播放**：浏览器通常要求先有用户交互；这是平台限制，不是播放器故障。
- **字体不同**：字体由宿主页面用 CSS/`@font-face` 加载，缺失时会回退到浏览器字体栈。
- **媒体在编辑器可见、交付后失效**：检查是否使用了 `blob:`、相对地址或带短期鉴权参数的 URL。
- **自定义元素被阻止**：通过 `renderers` 提供适配器，并在发布前运行兼容性审计。

## 7. 项目维护与发布

在 XSlide 仓库根目录执行：

```bash
npm ci
npm run clean
npm run test:core
npm run test:player
npm run verify:player-package
npm run build
```

`npm run build` 会从干净的源码入口构建前后端、生成播放器 `.tgz` 与 `SHA256SUMS.txt`，并把它们和本指南放入 `dist/public/downloads/`。最终可部署目录是 `dist/`，其中 Nginx 静态根目录应指向 `dist/public/`。

许可证为 `AGPL-3.0-only`。通过网络提供修改版本时，请同时履行对应的源码开放义务。
