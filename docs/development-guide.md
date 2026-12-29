# XSlide 开发指南

本指南描述当前仓库的实际工程结构、数据流和开发约束，面向开发人员和后续 AI。
项目功能介绍见 [`README_zh.md`](../README_zh.md)，生产部署见
[`DEPLOYMENT.md`](../DEPLOYMENT.md)。

XSlide 的合并基线、运行方式和实测结果见[上游合并与验收](./upstream-integration.md)。

独立开发分支为 `main`，仓库、入口与老文稿迁移详见 [XSlide 使用与迁移](./xslide.md)。`npm test` 先构建播放器，再验证四组测试。导出选页由 `serializePresentation(selection)` 统一生成，原稿、模板和 PPTX 读取共用播放器校验。

## 1. 项目总览

XSlide 是一个 Vue 3 + TypeScript 的 Web 幻灯片编辑器。独立维护的功能包括以下几项。

- 单用户云文稿、PostgreSQL 持久化、Session 登录和乐观锁；
- 服务端媒体代理和加密保存的媒体 API Key；
- 无数据库的本地文稿模式、智能体 CLI 和基于正式播放器的 PNG 预览；
- 本地 AI 创作工作区，可生成独立原生文稿、预览并应用局部修改；
- 与 Vue 解耦的动画、Morph、PPTX 元数据核心；
- 可独立发布、无框架依赖的 DOM 播放器；
- 版本化演示文稿 JSON、兼容性审计和资源可移植性审计。

推荐开发环境为 Node.js 22 和 npm。播放器包声明的最低运行版本是 Node.js 18，
但仓库 CI、构建和后端统一以 Node.js 22 验证。

需要将课件嵌入课堂或由教师翻页控制教学活动时，先阅读
[课堂课件接入审读](./classroom-presentation-review.md)。其中区分现有能力和建议方案；
课堂平台适配及正式学习数据由宿主负责，不属于播放器的既有通用契约。

本地 AI 工作区的模型配置、已实现范围和限制见[AI 创作工作区](./ai-workspace.md)；图片生成、
课堂活动等后续设计见[AI 课件创作方案](./ai-courseware-authoring.md)。活动编辑器的命令行控制
见[本地编辑器与智能体控制](./local-agent-editor.md)。

## 2. 总体架构

```mermaid
flowchart LR
  UI["Vue 编辑器 / 移动端"] --> Store["Pinia 状态"]
  Store --> Serialize["serializePresentation / migratePresentation"]
  Serialize --> JSON["schemaVersion = 6 的文稿 JSON"]
  JSON --> Cloud["Cloud API / PostgreSQL JSONB"]
  JSON --> Adapter["PresentationPlayerCanvas"]
  Adapter --> Player["xslide-presentation-player"]
  Core["@xslide/presentation-core"] --> Store
  Core --> Player
  PPTX["PPTX / OOXML"] --> Import["pptxtojson + 元数据解析"]
  Import --> Store
  Media["媒体服务"] <--> Cloud
```

关键边界：

- `src/` 是编辑器、移动端、云文稿 UI 和 Vue 适配层。
- `packages/presentation-core` 是无 UI 的领域内核，不得导入 Vue、Pinia 或编辑器组件。
- `packages/presentation-player` 是正式播放实现，不依赖 Vue，通过 DOM、Web Animations、
  ECharts SVG 和浏览器原生媒体工作。
- 单向实心箭头的擦除动画会从形状路径测量箭头底边；仅当箭头自身是动画目标时，播放器
  跨过三角箭头头部区间，避免矩形裁剪造成半边箭头折叠。组合、段落和普通形状保持连续擦除。
- `backend/` 是独立 Node.js HTTP 服务：云模式保存到 PostgreSQL JSONB，本地模式以文件和 revision 保存。
- 编辑器预览先由 `serializePresentation()` 生成正式 JSON，再通过工作区安装包
  `xslide-presentation-player` 播放。不要在编辑器里维护第二套播放语义。

## 3. 目录地图

| 路径 | 职责 | 常见入口 |
| --- | --- | --- |
| `src/main.ts`、`src/App.vue` | 应用启动、登录/编辑/放映/移动端分流 | `src/App.vue` |
| `src/store/` | Pinia 编辑状态、云文稿、播放状态、撤销重做 | `slides.ts`、`documents.ts` |
| `src/types/` | 编辑器使用的页面、元素和业务类型 | `slides.ts`、`cloud.ts` |
| `src/views/Editor/` | 桌面编辑器、画布、面板和工具栏 | `index.vue`、`Canvas/`、`Toolbar/` |
| `src/views/Screen/` | 播放器 Vue 生命周期适配、演讲者和观众视图 | `PresentationPlayerCanvas.vue` |
| `src/views/Mobile/` | 移动端编辑和预览 | `index.vue` |
| `src/views/components/element/` | 各元素在编辑器中的渲染组件 | `*Element/` |
| `src/hooks/` | 跨组件编辑操作和导入导出流程 | `useImport.ts`、`useExport.ts` |
| `src/utils/presentation.ts` | 正式文稿创建、序列化、迁移和应用 | `serializePresentation()` |
| `src/configs/` | 动画、字体、形状、快捷键等静态配置 | `animation.ts` |
| `packages/presentation-core/` | schema、PPTX 元数据、动画、Morph、播放游标 | `src/index.ts` |
| `packages/presentation-player/` | 独立 DOM 渲染器和播放器公共 API | `src/index.ts`、`src/player.ts` |
| `backend/` | 身份认证、文稿 CRUD、媒体代理、数据库初始化 | `index.mjs` |
| `src/agent/` | 本地编辑器命令、批处理校验和正式播放器预览 | `bridge.ts`、`operations.ts` |
| `src/agent/ai.ts` | AI 上下文、草稿授权、预览和应用 | `prepareAiPreview()` |
| `src/views/Editor/AIWorkspacePanel.vue` | 本地模型配置与 AI 创作工作区 | 顶部“AI 创作” |
| `backend/local-server.mjs` | 回环服务、命令分发、本机文件文稿与远端 Media | `local-documents.mjs`、`agent-bridge.mjs` |
| `backend/ai-assistant.mjs` | 本机模型配置适配、JSON 草稿与请求限制 | `requestAiDraft()` |
| `scripts/` | 清理、迁移、播放器打包、统一产物装配 | `assemble-dist.mjs` |
| `doc/`、`docs/` | 专题说明和当前工程文档 | `docs/README.md` |

`dist/`、`.build/`、`release/`、`packages/presentation-player/dist/` 和
`*.tsbuildinfo` 都是生成产物，不应作为源码修改。

## 4. 本地开发

### 4.1 安装依赖

在仓库根目录执行：

```bash
npm ci
```

只在主动修改依赖时使用 `npm install`，并提交同步更新的 `package-lock.json`。

### 4.2 启动前端

```bash
npm run dev
```

`predev` 会先构建播放器，因此播放器源码修改能进入编辑器实际使用的 `dist` 入口。
Vite 默认监听 `http://127.0.0.1:5173/`；端口被占用时会顺延。若端口变化，后端的
`XSLIDE_ALLOWED_ORIGIN` 也必须使用实际地址。

### 4.3 启动云文稿后端

开发云端文稿功能时需要 PostgreSQL 和云 API。日常备课和本地文件模式使用 `npm run local:start`。
以 [`backend/local.env.example`](../backend/local.env.example) 为模板创建忽略提交的
`backend/local.env`，填入本地数据库和密钥。

后端不会自动加载 `.env`。PowerShell 7 可在独立终端中执行：

```powershell
Get-Content backend/local.env | ForEach-Object {
  if ($_ -match '^\s*([^#][^=]*)=(.*)$') {
    [Environment]::SetEnvironmentVariable($matches[1].Trim(), $matches[2], 'Process')
  }
}
npm run cloud-server
```

Bash 可执行：

```bash
set -a
source backend/local.env
set +a
npm run cloud-server
```

健康检查为 `GET http://127.0.0.1:3175/api/cloud/health`。后端启动时会创建或补齐
PostgreSQL 表；首次创建用户时必须提供 `scrypt$...` 格式的管理员密码哈希。

无需数据库的本地使用可运行 `npm run local:start`，打开 `http://127.0.0.1:5190/`。
文稿保存在被 Git 忽略的 `backend/data/local-editor/documents/`，CLI 由 `npm run xslide -- help`
查看。首次自动构建，源码更新后先停止服务再运行 `npm run local:start -- --rebuild`。
详细使用、连接保护和失败恢复见[本地编辑器与智能体控制](./local-agent-editor.md)。

Media 公网入口由阿里云网关终止 HTTPS，经 WireGuard 复用腾讯云 `media.kjxs.top` 内网路由；
XSlide 继续保存 `media.kjxs.site` 公开链接。2026-11-06 已完成真实 WebP 上传、外链读取和
带图片预览验收，拓扑、备份位置和验证记录见上述专题文档。

### 4.4 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 构建播放器后启动 Vite 开发服务器 |
| `npm run cloud-server` | 启动云文稿 API |
| `npm run local:start` / `local:stop` / `local:status` | 启动、停止或查询后台本地编辑器 |
| `npm run local` / `local:serve` | 前台运行本地编辑器，有/无构建 |
| `npm run xslide -- help` | 查看智能体控制、上传和预览命令 |
| `npm run test:local` | 验证本地文件保存、图片优化和命令桥 |
| `npm run test:core` | 运行领域核心测试 |
| `npm run test:player` | 运行播放器单元和 DOM 测试 |
| `npm run check:docs` | 检查仓库内 Markdown 本地链接 |
| `npm run type-check` | 运行 Vue/TypeScript 类型检查 |
| `npm run lint` | 自动修复并检查整个仓库的 ESLint 问题 |
| `npm run build:player` | 生成播放器 `dist` |
| `npm run verify:player-package` | 验证构建入口和独立消费者安装 |
| `npm run build-only` | 只构建前端到 `.build/frontend` |
| `npm run build` | 生成完整 `dist/` 和播放器离线包 |
| `npm run clean` | 删除受控生成产物 |

`npm run lint` 带 `--fix`，可能改动大量文件。日常修改优先对涉及文件执行定向 ESLint，
全仓修复前先检查工作区。

## 5. 文稿数据与状态

### 5.1 编辑状态

`src/store/slides.ts` 是编辑内容的主状态：

- `title`、`theme`：文稿标题和主题；
- `slides`：页面、元素、动画、转场、备注和批注；
- `slideIndex`：当前编辑/播放页；
- `viewportSize`、`viewportRatio`：逻辑画布宽度和宽高比；
- `templates`：编辑器模板列表，不属于正式保存内容。

默认逻辑画布为 `1000 × 562.5`。元素坐标和尺寸均基于逻辑画布，编辑画布、缩略图和
播放器只改变整体缩放，不应把屏幕像素反写为文稿坐标。

`src/store/main.ts` 保存选择、画布缩放、面板开关等临时 UI 状态；
`src/store/documents.ts` 管理登录、文稿列表、脏状态、保存和 revision；
`src/store/snapshot.ts` 使用 IndexedDB 保存最多 20 个撤销/重做快照；操作串行写入并去除相同内容。
智能体通过 `commitSlidesTransaction()` 检查原稿未变，先暂存前后历史再写入 Pinia，一批为一次撤销。

### 5.2 正式 JSON

唯一序列化入口是 `src/utils/presentation.ts`：

- `createBlankPresentation()` 创建版本化空文稿；
- `serializePresentation()` 从 Pinia 生成不含 Proxy 的稳定 JSON 快照；
- `migratePresentation()` 接受旧版本数据并迁移到当前 schema；
- `applyPresentation()` 将正式文稿安全应用到编辑状态。

当前 `schemaVersion` 为 6，由 `packages/presentation-core/src/types.ts` 定义。正式文稿包含
标题、画布尺寸、主题、页面和最后播放页。新增持久化字段时必须同时处理：

1. 编辑器类型和默认值；
2. 旧文稿迁移；
3. 播放器类型、校验和兼容性；
4. JSON 导入/导出及云保存；
5. 测试、公共声明和文档。

不要从组件或云服务手工拼装另一种文稿结构。

版本 6 增加页面的 `hidden`、漏斗图 `funnel`，以及表格的 `cellPadding`（上右下左，单位 px）、单元格 `style.lineHeight`、`formula` 和 `formulaDecimalPlaces`（0 至 5）。旧页默认可见，未指定公式的单元格沿用原文，未指定精度时自动显示。缺少 `rowHeights` 时仍回退到 `cellMinHeight`。公式求值及结构编辑后的地址更新由 core 统一处理。

版本 5 的网页组件动画可指定 `target.widgetPart`；缺省时动画作用于整个元素。表格可用
`rowHeights` 保存各行最小高度，旧数据或缺少的行仍使用 `cellMinHeight`。线条可用
`startBinding` / `endBinding` 指向同页形状及其四边中点；旧线条没有绑定，几何保持不变。
旧圆角对话框缺少关键点时，迁移补入原始默认值而不改动已有路径。

### 5.3 元素身份

每个页面元素都有页面内唯一 `id`。与平滑关联有关的字段是：

- `name`：用户或 PPTX 中的对象名称；
- `source`：导入 PPTX 的 `slideIndex`、`shapeId`、`creationId` 等来源信息；
- `morphKey`：编辑器记录的跨页稳定身份。

同页复制表示新对象，应生成新的身份；跨页复制或复制整页表示对象延续，应保留或派生
稳定 `morphKey`。统一使用 `presentationMorphKeyForCopy()`，不要在粘贴逻辑中自行猜测。

连接线的形状 ID 也必须在复制时重映射；未一同复制的目标应解除绑定。移动、缩放或旋转
形状时，编辑器根据形状最终几何批量更新相连端点和曲线控制点；主动移动线条时，未一同
变换的目标解除绑定。删除目标后保留端点位置。`src/utils/presentation.ts` 加载文稿时会
清理无效绑定并解析有效连接；Pinia action 和画布预览分别更新持久状态与拖动过程。
播放器使用保存的线条几何，不在播放中重新计算绑定。PowerPoint 标准对象只接收静态线条
几何；本项目导出的标准版 PPTX 内嵌完整 XSlide 文稿，可供网页播放器读取。

## 6. 编辑器开发约定

### 6.1 数据修改

- 内容修改优先通过 `useSlidesStore()` action 完成，让云文稿脏状态追踪能观察到操作。
- 完成一个用户可撤销的编辑动作后，通过 `useHistorySnapshot()` 添加历史快照。
- 页面切换、模板加载等非内容状态不要制造无意义保存或撤销记录。
- 批量改 ID 时必须同步更新组合、动画目标、页面链接、连接线和 Morph 页面对关联。
- 不要原地复用来自剪贴板、模板或外部 JSON 的对象；先深拷贝，再生成新 ID。

### 6.2 新增或修改元素类型

至少检查以下位置：

1. `src/types/slides.ts` 的元素联合类型；
2. `src/views/components/element/` 的基础渲染和编辑渲染；
3. `src/views/Editor/Canvas/EditableElement.vue` 及工具栏路由；
4. 缩略图、移动端、导入、导出和复制逻辑；
5. `packages/presentation-player/src/renderer.ts` 和公共类型；
6. 兼容性矩阵、资源审计和 DOM 测试；
7. `doc/AI_PPT_SCHEMA.md` 与 `doc/CustomElement.md`。

编辑器能显示并不等于独立播放器能交付，两个入口都必须验证。

### 6.3 富文本

演讲者备注折叠栏可点击展开并聚焦；备注编辑器按页面 ID 隔离，内容事务立即写入
Pinia action，并按现有防抖规则记录快照，避免快速切页丢字或串页。外部内容更新需要同步，
但不能把同步本身作为用户编辑再次保存。

文本框的文字区域优先使用原生光标和拖选，不放置覆盖文字的透明拖动层。
选中单个文本框或组合中的激活文本后，框外左侧显示固定屏幕尺寸的移动手柄，
按住即可拖动；通过画布原有 `dragElement` 保留吸附、Ctrl 复制、Shift 方向约束和快照。
左键静止按住 450ms 后可拖动整个文本框；提前移动超过 5px、松开或窗口失焦取消等待。
内边距仍可直接拖动，Ctrl/Shift 组合选择、缩放和旋转沿用画布现有逻辑。

文本内容是 HTML，编辑器使用 ProseMirror。外部不可信文稿必须由宿主通过播放器的
`sanitizeHtml` 清理。改变富文本结构时要同时检查编辑器、缩略图、播放器、文本 Morph、
PPTX 导入导出和 JSON 迁移。

## 7. 动画、时间线与 Morph

### 7.1 双层动画表示

`Slide.animationTimeline` 是框架无关的正式时间线，使用：

- `click`：等待用户触发；
- `withPrevious`：与上一事件同时；
- `afterPrevious` / `auto`：上一事件完成后自动开始。

`Slide.animations` 是编辑器兼容层，分别使用 `click`、`meantime`、`auto`。PPTX 导入会保存
正式时间线，并生成兼容动画供现有编辑器面板使用。不要在不同播放器里分别解释触发语义；
统一由 `packages/presentation-core/src/player.ts` 的 `compileAnimationSteps()` 和
`PresentationPlayerController` 编译步骤。

进入新页面时：

- 首动画为 `withPrevious`：与页面转场同时开始；
- 首动画为 `afterPrevious`：等待转场结束后开始；
- 首动画为 `click`：转场后保持等待；
- 连续自动步骤按 `autoAdvance` 链执行。

滚轮、键盘和点击调用的是同一播放游标。滚轮一手势最多推进一个动画步骤：播放过程中滚动
先立即完成当前步骤，空闲时再推进下一步骤，只有当前页步骤耗尽后才翻页。

网页组件的业务状态使用播放器内独立的运行时 store，以 `widgetStateKey`（缺省为元素 ID）
读写；默认 store 随 `load()` 重置，宿主可注入同步 store。组件在状态变化时写入，离页后旧
组件的写入被忽略。播放器向组件提供编译后步骤的开始通知和恢复游标通知，重建或快速跳转时
不重放业务事件；核心仍是触发顺序的唯一来源。状态不属于文稿 schema。网页组件同页复制及
模板新建采用新 state key，跨页复制保留 key；旧组件缺少 key 时跨页副本使用源元素 ID。

### 7.2 动画效果

效果名称、方向和编辑器选项在 `src/configs/animation.ts`；规范化、关键帧计划和旧效果映射在
`packages/presentation-core/src/effects.ts`；DOM 执行在 core 的 `browser.ts` 和播放器中。
增加效果时必须同时检查入场/退场/强调分类、方向、终态、反向播放、延迟、重复和降级行为。
擦除动画的 clip 必须按目标 SVG 描边和线端 marker 留出外扩余量，不能用元素边界上的
`inset(0)`，否则箭头尖角和粗描边会在播放过程中被切成半边。

### 7.3 Morph 关联规则

Morph 配置属于目标页的 `Slide.transition.morph`，表示“从上一页到当前页”的关系：

- `links`：用户手工建立的对象对，优先级最高，允许不同元素类型通过交叉淡化连接；
- `excludedToElementIds`：用户明确取消关联的目标对象，自动匹配不得恢复；
- 唯一的同类型 `!!名称`：PowerPoint 风格强制关联；
- `morphKey`、PPTX `creationId`、相同元素 `id`：稳定身份信号；
- `shapeId`、普通名称、内容、外观、位置和尺寸：自动评分的辅助信号。

自动评分阈值当前为 80。稳定身份可直接匹配；纯启发式匹配必须达到阈值且不能并列。明确存在
不同 `morphKey` 时视为不同对象，位置或外观相似不能覆盖用户身份。真实规则以
`packages/presentation-core/src/morph.ts` 和对应测试为准。

选择窗格是建立、取消和切换手工关联的编辑入口。只有当前页转场为 Morph 时才展示关联状态。
手工关联选择上一页对象后，应回到原页并写入当前页的 `links`；取消时写入排除项，避免自动
评分重新连接。

### 7.4 Morph 渲染

播放器使用对象几何变换、交叉淡化和文字 Morph。`byWord` / `byChar` 模式由
`packages/presentation-player/src/textMorph.ts` 进行分词、匹配和光流画布过渡。完全未变化的
匹配对象通过 `presentationMorphNeedsAnimation()` 跳过合成动画，避免开始/结束时重新栅格化
造成闪烁或位移。形状路径单独插值时，只有几何确实变化才动画化形状根节点；未变化的内嵌文字
和相同计算样式不得创建空动画，以免浏览器重复栅格化字形造成抖动。

修改 Morph 时至少运行 core Morph 测试、player 文本 Morph/DOM 测试，并在真实浏览器中验证：

- 不变对象不闪烁；
- 文字内容、颜色、字号和容器尺寸变化；
- 图片、形状、线条的移动、缩放和旋转；
- 手工关联、取消、切换和复制后的身份；
- 快速滚轮抢占与连续翻页。

当前正式放映路径在 `packages/presentation-player`。仓库里若存在未被组件引用的旧 Vue 播放
helper，不应被当作行为规范或单独修补。

## 8. PPTX 导入与导出

[WPS 往返实测](./pptx-fidelity.md) 列出保留原版、标准版和纯图版的适用范围。完整打开普通 PPTX 并确认页序和来源一致后，编辑器在 `originalPptx` 中暂存原文件、文稿快照与精确匹配的对象 ID，切换文稿时释放。原文件不进入历史、文稿序列化或云端保存。`src/utils/pptxOriginal.ts` 比较编辑前后的语义，排除自动测量造成的高度差异。`packages/presentation-core/src/pptxOriginal.ts` 核对源包、页序、对象类型和 ID，`pptxTextEdit.ts` 核对原文和格式分段。未修改时直接交付原文件，回写失败不输出部分改动，用户可自行选择标准版。

在本机和教师入口，用户主动选择后，`src/services/originalLibrary.ts` 用独立的 IndexedDB 保存导入时的字节、基准文稿和对象 ID。文稿 ID 与来源页用于恢复候选，真正回写仍需通过上述检查。取消、删除文稿或成功保存已替换的来源会清理当前浏览器的关联。没有跨设备缓存同步。

### XClass 教师端接入

本机服务仅在 `/?embed=xclass` 允许指定教师来源嵌入。变更来源时同步检查 `backend/local-server.mjs` 的 frame-ancestors 和 `src/services/embedded.ts` 的父窗口校验。父窗口发起 `xslide:connect:1`，通过独占 MessagePort 传递文稿请求、响应和未保存状态。编辑器不持有教师凭据，不启动本机智能体。普通独立入口继续使用原 API。

Windows 教师端可固定本工程的一次构建，使用 Tauri 专用的 `https://xslide.localhost/?embed=xclass` 入口。在这个入口上，原生宿主根据本次启动时的教师地址设置 frame-ancestors 和 `xslide-teacher-origin` 元数据。编辑器只接受该精确来源的父窗口，不读取查询串中的来源。独立服务的允许列表不变。此入口和普通浏览器分开保存本地原版缓存，首次迁移前请保留 PPTX。

教师端负责登录、插件权限和修订号校验。请求仅含 list、get、create、save、rename、duplicate、delete。文稿请求上限 50 MiB，单张 PNG、JPEG、WebP 上限 25 MiB。课件应用不接收学生数据或执行项目活动。联调至少覆盖未安装、安装、导入编辑、未保存返回、保存重开、卸载重装、冲突、放映和原版导出。

标准版导出的 PPTX 如带有互动原稿，编辑器允许选择恢复原稿或读取外部编辑的版面。两条路径独立，选择原稿不会合并 WPS 后改的文字。纯图版只包含页面图片，保留隐藏状态。组合动画展开时，同批后续成员使用与上一动画同时触发，避免增加点击次数。

普通 PPTX 版面导入合并两条信息流。`pptxTheme.ts` 补充单母版的简体中文主题字体和表格主题色。

- `pptxtojson` 解析可见元素、布局和大部分样式；
- `packages/presentation-core/src/pptx.ts` 直接读取 OOXML，保留转场、时间节点、Shape ID、
  Creation ID、名称和动画原始信息。

`src/utils/pptxImport.ts` 将来源身份映射到编辑器元素；`src/hooks/useImport.ts` 负责创建页面、
解析元素、解析动画目标和生成兼容动画。新增导入能力时应尽量保留无法完整解释的原始元数据，
并给出明确的 approximate/unsupported 兼容级别，而不是静默丢弃。
PPTX 箭头 preset 的 `adj1` / `adj2` 必须结合形状宽高换算为编辑器的杆身粗细和箭头长度；
不能只保留一个调整值，否则导入后虽然仍是箭头类型，几何外观和后续编辑都会失真。

导入还原不等于导出回写。涉及 PPTX 的问题必须分别标注“导入、编辑器渲染、播放器渲染、
PPTX 导出”中的哪一层。

标准 PPTX 导出先由 PptxGenJS 创建静态对象，并使用 `xslide:<elementId>` 对象名建立稳定映射；随后 `src/utils/pptxExport.ts` 用 JSZip 写入可兼容的 `p:transition` 和 `p:timing`。`resolvePptxExportTimeline()` 统一选择正式 `animationTimeline` 或将旧 `animations` 转换为正式时间线。可合并的图形与文字还原成一个原生对象，符合条件且图层连续的简单组合写成 `p:grpSp`，保留组合动画目标。无法还原的组合才把动画展开到成员对象。OOXML 时间树必须保持 Office 的 `tmRoot -> mainSeq -> click group -> effect` 层级，不能退回平铺 `cTn`；触发映射为 `clickEffect`、`withEffect`、`afterEffect`，飞入方向同时写入 `presetSubtype` 和实际坐标行为。导出前必须通过 `analyzePptxExportCompatibility()` 呈现 exact/approximate/flattened/unsupported，不能静默丢弃动画。网页组件在 PowerPoint 中使用 poster 或占位图静态化，同时完整网页播放文稿写入 PPTX 包内的 `xslide/presentation.json`；包级 Content Type 和 Relationship 由 core 生成，NPM 播放器通过 `readPlayerDocument()` 提取，不能另造旁路 sidecar 文件。

编辑器未显式设置转场时沿用播放器默认的纵向 push；`no/fade/slideX/slideY` 分别导出为 PowerPoint 的 cut/fade/横向 push/纵向 push。浏览器专有的 3D、旋转和缩放转场导出为最接近的标准效果。元素的 appear/fade/wipe/fly/zoom、运动路径、旋转和缩放写入原生行为；float/bounce/pulse 等标记为近似。导入时方向优先读取 effect filter，其次读取 Office `presetSubtype`，以保证再次导出时不丢失飞入方向。

## 9. 独立播放器

公共入口为 `packages/presentation-player/src/index.ts`，主要 API 包括：

- `createPresentationPlayer()` / `DomPresentationPlayer`；
- `readPlayerDocument()`、schema 校验；
- `analyzePresentationCompatibility()`；
- `analyzePresentationResources()`；
- `definePresentationWidget()` / `inspectPresentationRequirements()`；
- 时间线、图表、图片和资源辅助 API。

播放器必须保持框架无关，不得导入 `src/`、Vue、Pinia 或私有工作区运行时。公共 API 变更时
同步维护 `src/public.d.ts`、包 README、使用指南、构建验证和独立消费者验证。

同源网页内容使用 `PlayerOptions.widgets` 注册表。普通编辑器插入要求友好名称，并自动生成持久化的 `widgetId` 和 state key。宿主先通过 `inspectPresentationRequirements()` 取得每个 `widgetId`、友好名称、页码、元素 ID、尺寸和出现时机，再以精确 `widgetId` 注册实现；名称解析仅作为便捷回退。新建组件默认立即挂载、允许交互，并使用 `fit + contain + hidden`：固定在元素矩形内、鼠标位于组件上时不把滚轮交给播放器。插入时可开启 `document` 长页面滚动、显示滚动条及 `handoff` 边界翻页。版本和延迟挂载等高级字段保留在 schema 中供外部生成器使用。

网页组件动画默认作用于整个组件。编辑器可为动画填写 `target.widgetPart`，由宿主在真实组件中同步渲染同名的 HTML `data-xslide-widget-part` 节点；同名节点共享该动画。核心时间线把整体和不同部件作为独立目标，旧文稿没有该字段时继续作用于整体。播放器在放映、后退和定位时重建部件状态；为准备初始隐藏状态，使用部件动画的组件即使配置 `onReveal` 也立即挂载。名称缺失通过 `onWidgetIssue` 报告，不能退回动画整个组件。Canvas、跨源 iframe、Shadow DOM 和异步生成的内部节点不在此 DOM 目标协议内。标准 PPTX 不支持组件内部动画，兼容性报告将其标为 unsupported，嵌入的网页文稿保留完整数据。

根应用依赖的是播放器正式包名和已构建 `dist`，而不是 Vite 源码别名。因此修改播放器后，
在浏览器检查前至少执行：

```bash
npm run build:player
npm run test:player
```

完整外部交付契约见 [播放器架构](./presentation-player-architecture.md) 和
[播放器使用指南](./presentation-player-usage.md)。

组件注册缺失或版本不兼容时，播放器保留 `onWidgetIssue` 阻塞诊断，但可使用文稿现有 `poster` 经宿主资源策略解析后显示静态海报。该回退只改善独立预览，不运行组件、不使协议检查通过，也不替代课堂宿主。兼容实现正常注册时不加载回退海报；资源策略拒绝时不加载图片。相关行为由播放器 DOM 测试覆盖。

## 10. 云文稿、数据库与媒体

后端是单用户 Node.js HTTP API：

- Cookie 中保存随机 Session Token，数据库只保存 SHA-256 哈希；
- 密码使用带随机盐的 scrypt 哈希；
- 文稿内容保存在 PostgreSQL `presentations.content_json` JSONB；
- 保存请求携带 `revision`，条件更新失败返回 `409 version_conflict`；
- 删除是 `deleted_at` 软删除；
- 媒体 API Key 使用 AES-256-GCM 加密后存储；
- 文件上传经 `/api/cloud/documents/{id}/media` 代理到外部媒体服务；音视频保持流式，图片和 poster
  在受限缓冲中优化为 WebP，具体格式例外和参数见[本地控制指南](./local-agent-editor.md#上传与预览)。

本机编辑器未绑定媒体中心时，经 `backend/local-images.mjs` 校验的 PNG、JPEG、WebP 可以按原始字节嵌入文稿。保存时再次验证新增图片。文稿保存请求限 50 MiB，前端为主题、标题等预留 64 KiB 后按页计算 UTF-8 大小。跨重启验证见[本机控制指南](./local-agent-editor.md)。

浏览器中的 Blob URL 不能持久交付。保存前，`src/services/media.ts` 会物化待上传媒体并把
文稿中的临时资源替换为长期 URL。不要把数据库 URL、密码哈希、Session、媒体 API Key、
凭据密钥、数据库文件或真实 `backend/local.env` 提交到 Git。

API、环境变量和生产配置分别见 [`backend/README.md`](../backend/README.md) 与
[`DEPLOYMENT.md`](../DEPLOYMENT.md)。

## 11. 测试与验收

首次安装或播放器发生变化时，先执行 `npm run build:player`，再执行 `npm run test:editor`。保留完整 Git 历史时，可用 `npm run bench:playback` 比较当前控制器和合并前快照的前进与回退耗时。

按修改范围选择最低验证集：

| 修改范围 | 最低验证 |
| --- | --- |
| 文档 | `npm run check:docs`、`git diff --check`，人工检查命令 |
| 普通 Vue/TS 编辑器 | 定向 ESLint、`npm run type-check`、`npm run build-only` |
| 编辑器连接线或可编辑形状 | `npm run test:editor`，加普通编辑器检查和真实浏览器交互验证 |
| core 类型/动画/Morph/schema | `npm run test:core`、`npm run type-check` |
| 播放器渲染或 API | `npm run test:core`、`npm run test:player`、`npm run build:player` |
| 播放器发布契约 | 上述测试加 `npm run verify:player-package` |
| 完整发布 | `npm run clean` 后运行 core/editor/player 测试、包验证和 `npm run build` |
| 后端 | 对修改的 `.mjs` 做语法检查，并用真实 PostgreSQL 验证 health、登录和相关 API |
| 本地服务与智能体 | `npm run test:local`、`npm run test:editor`，加普通编辑器检查和真实浏览器闭环 |

UI、动画和 Morph 不能只靠单元测试。需要在真实 Chromium 浏览器中检查布局、交互、动画终态、
快速连续输入、页面缩放和字体栅格差异。截图基准范围见
[播放器兼容基准](./presentation-player-compatibility.md)。

## 12. 构建、发布与部署

`npm run build` 的主要阶段：

1. 构建播放器到 `packages/presentation-player/dist`；
2. 类型检查；
3. 构建前端到 `.build/frontend`；
4. `npm pack` 播放器到 `release/` 并生成 SHA-256；
5. `scripts/assemble-dist.mjs` 原子装配统一 `dist/`。

最终目录：

```text
dist/
├── public/                 # Nginx 静态根目录
│   └── downloads/          # 播放器 tgz、SHA256 和使用指南
└── backend/                # 生产 Node.js 后端源码
```

维护分支 `main` 不触发 Pages 部署。历史分支 `master` 保留原有的推送部署工作流。
`release-presentation-player.yml` 支持手动测试和打包，推送 `presentation-player-v*` 标签会尝试发布 npm 并创建 GitHub Release。当前包未在本次维护中发布。首次发布前应核对包所有权、版本和仓库绑定，旧仓库与旧包的配置不适用于新名称。

不要手工编辑或复用旧 `dist/` / `release/`。生产部署流程以
[`DEPLOYMENT.md`](../DEPLOYMENT.md) 为准。

## 13. 代码与提交规范

- Vue 3 Composition API，组件优先使用 `<script setup lang="ts">`。
- TypeScript 开启类型检查；公共边界优先显式类型，避免无依据的 `any`。
- 2 空格缩进、单引号、不写分号；具体规则见 `.eslintrc.cjs`。
- SCSS 全局变量和 mixin 由 Vite 自动注入。
- 通用领域逻辑放 core，播放器 DOM 逻辑放 player，Vue 交互放 `src/`。
- 不因修复单个入口而复制一套算法；先找到公共事实来源。
- 提交信息遵循 Conventional Commits：`feat`、`fix`、`refactor`、`test`、`docs`、
  `build`、`chore` 等，规则见 `commitlint.config.cjs`。
- 保留用户已有的未提交修改，不重置或格式化无关文件。

## 14. 常见排查入口

| 现象 | 首先检查 |
| --- | --- |
| 编辑器改动未保存或切文稿被阻止 | `src/store/documents.ts` 的 dirty/save/revision |
| 播放器代码修改后页面仍是旧行为 | 是否执行 `npm run build:player`，根应用使用的是包 `dist` |
| 动画顺序错误 | `compileAnimationSteps()`、trigger 映射和目标去重 key |
| 进入页面首动画时机错误 | `consumeSlideEntryAnimations()` 和目标页 transition |
| Morph 关联错误 | 目标页 `links` / exclusions、`morphKey`、`source` 和评分测试 |
| Morph 不变对象闪烁 | `presentationMorphNeedsAnimation()` 与字体/子像素栅格化 |
| 文字 Morph 不自然 | `textMorph.ts` 分词、token 匹配、光流网格和降级路径 |
| 滚轮直接翻页或延迟 | player 的 wheel gesture、播放队列抢占和 controller cursor |
| PPTX 动画目标丢失 | OOXML `sourceShapeId` 到 element/group ID 映射 |
| 媒体编辑器可见但交付失效 | `blob:`、相对 URL、上传物化、CORS/MIME/Range |
| 其他项目安装播放器失败 | `verify:player-package` 和包 `exports` / `public.d.ts` |

## 15. 文档维护清单

完成结构性修改时确认：

- 入口、目录职责和架构图是否仍准确；
- `package.json` 命令和 CI 是否一致；
- schema 版本、迁移和公共类型是否同步；
- 动画/Morph 行为是否更新说明和测试；
- 后端环境变量、数据存储和安全边界是否更新；
- 发布版本、安装方式和生成文件名是否仍准确；
- `README_zh.md`、`README.md`、`docs/`、包 README 是否存在冲突。

文档应解释稳定边界和决策，易变化的完整类型、评分常量和兼容矩阵应链接到代码及测试，
避免维护第二份事实。
