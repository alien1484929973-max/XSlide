# 本地编辑器与智能体控制

本地模式把文稿保存在本机文件中，通过回环 HTTP 服务连接正在打开的编辑器。
智能体读取原生 JSON、提交一批可撤销的修改，再取得 PNG 预览继续调整。
本机未绑定媒体中心时，普通图片可以随课件保存。已绑定的远端 Media 默认地址为 `https://media.kjxs.site`。

## 启动和保存位置

本机服务优先读取 `XSLIDE_*`，兼容对应的 `PPTIST_*` 设置。原目录的本机文稿不会随仓库改名自动移动。迁移请参阅 [XSlide 使用与迁移](./xslide.md)。

在仓库根目录执行以下命令。

```bash
npm ci
npm run local:start
```

首次启动会构建播放器和前端，然后在后台启动服务。打开 `http://127.0.0.1:5190/`，
保留至少一个编辑器页面，智能体命令才会有执行目标。

```bash
npm run local:status
npm run local:stop
# 修改源码后重新构建和启动
npm run local:start -- --rebuild
```

重新构建前先停止服务。需要前台日志时使用 `npm run local`（重新构建后启动）或
`npm run local:serve`（复用现有构建）。本地模式不使用 `backend/local.env` 或 PostgreSQL，
不会迁移、覆盖云端文稿。

默认数据目录为 `backend/data/local-editor/`，已被 Git 忽略：

| 文件或目录 | 内容 |
| --- | --- |
| `documents/<uuid>.json` | 文稿、revision、时间和软删除标记 |
| `runtime.json` | 本次服务地址、进程号和随机智能体令牌 |
| `media-credential.json` | 本机 Media 凭据，绑定后才创建 |
| `ai-settings.json` | AI 创作工作区的本机模型配置与凭据，配置后才创建 |
| `previews/` | CLI 默认输出的 PNG |
| `server.log`、`server-error.log` | 后台启动日志 |

后台启动器限制 Windows 数据目录为当前用户和 SYSTEM 可访问；其他平台新目录使用 `0700`，
JSON 和日志使用 `0600`。本机凭据依赖系统文件权限保护；云后端仍采用原有的加密凭据存储。
更改端口或数据位置可设置 `XSLIDE_LOCAL_PORT`、`XSLIDE_LOCAL_DATA_DIR`；前端构建目录可用
`XSLIDE_LOCAL_FRONTEND_DIR` 指定。一个数据目录只运行一个服务实例。

## 智能体操作流程

普通用户也可以直接打开顶部“AI 创作”，用自然语言生成独立 PPT 或修改当前页/选中元素。
该入口复用这里描述的文稿事务和正式播放器，不需要调用 CLI。模型配置、权限与未验证范围见
[AI 创作工作区](./ai-workspace.md)。

命令返回 JSON，帮助和运行状态提示除外。旧版 `npm run agent` 和 `scripts/agent.mjs` 仍可调用。优先使用 `node scripts/xslide.mjs` 或下列 npm 入口。

```bash
npm run xslide -- status
npm run xslide -- schema
npm run xslide -- state --out backend/data/local-editor/state.json
npm run xslide -- create --title "新的课件"
npm run xslide -- save
npm run xslide -- open --id <document-id>
npm run xslide -- undo
npm run xslide -- redo
```

`create --file presentation.json` 接受完整、带 `schemaVersion` 的正式文稿，经校验、富文本净化
和 `migratePresentation()` 后创建为另一份文稿。切换或新建前若有未保存内容，先 `save`；
命令返回 `save_current_document_before_switching`，不会弹出无人处理的确认框。

`state` 返回 `documentId`、`revision`、`baseFingerprint`、保存状态、撤销游标和完整 `content`。
将读到的文稿 ID 和指纹放进修改文件：

```json
{
  "documentId": "<state.documentId>",
  "baseFingerprint": "<state.baseFingerprint>",
  "operations": [
    {
      "type": "element.add",
      "slideId": "<slide.id>",
      "element": {
        "type": "text",
        "left": 80,
        "top": 70,
        "width": 840,
        "height": 90,
        "content": "<p style=\"font-size:48px\">新的标题</p>"
      }
    }
  ]
}
```

```bash
npm run xslide -- apply --file operations.json --dry-run
npm run xslide -- apply --file operations.json --preview backend/data/local-editor/previews/result.png
npm run xslide -- save
npm run xslide -- preview --slide 0 --width 1600 --out backend/data/local-editor/previews/page-1.png
```

也可仅传操作数组，CLI 会先读取当前指纹再提交。需要依据先前画面精确修改时应传完整 envelope；
如果期间用户或另一个智能体改了内容，会返回 `stale_document`，此时重新读取和决策。
`dry-run` 返回候选 JSON 和新 ID，不改变编辑器，也不创建撤销记录；重试正式提交时未显式指定的
ID 会重新生成。

操作以原生文稿坐标表示，默认 `1000 × 562.5`，页码从 0 开始。一次允许 1–200 个操作：

| 操作 | 参数 |
| --- | --- |
| `element.add` | `slideId`、`element`；可省略新元素 ID 和 morphKey |
| `element.update` | `slideId`、`elementId`、`props` |
| `element.remove` | `slideId`、`elementId` |
| `element.order` | `slideId`、完整的 `elementIds` 顺序，后面的元素显示在上层 |
| `slide.add` | 可选 `afterSlideId`、`slide`；缺省追加空页 |
| `slide.update` | `slideId`、`props` |
| `slide.remove` | `slideId`，不能删除最后一页 |
| `slide.order` | 完整的 `slideIds` 顺序 |

`element.update` 可修改位置、缩放、旋转、样式、裁剪和滤镜等原生字段，禁止更换
`id/type/source/morphKey`。嵌套对象整体替换；元素字段以
[`src/types/slides.ts`](../src/types/slides.ts) 为准。`slide.update` 接受背景、备注、批注、
转场、动画时间线、旧动画及页面分类字段，字段范围由 `src/agent/operations.ts` 约束。
动画和 Morph 配置交给既有 core/player；移除或排序造成新的动画、页链接或手工 Morph 悬空引用时，
整批拒绝，需在同一批修正引用。既有未修改的富文本和身份字段保留。

一批修改经过完整校验后才提交，通过 Pinia 和 IndexedDB 生成一次撤销；提交前已有的人工修改先
保存为历史基线。文本初次布局产生的自动高度计入这一批。历史仍只覆盖页面内容，标题和全局主题
不通过此批处理接口修改。保存继续使用 revision 乐观锁，其他编辑器保存过的旧 revision 会冲突。

## 上传与预览

本机编辑器未配置 Media 时，导入 PPTX 或插入静态 PNG、JPEG、WebP 可直接保存。编辑器将图片交给本机服务校验格式、像素和解码结果，再把原始图片嵌入文稿。背景和形状填充图片也适用。已嵌入的图片再次保存时不会自动上传到远端，分享原稿也会分享图片原始数据。

单图默认上限 25 MiB 和 4000 万像素，支持用 `XSLIDE_MEDIA_MAX_IMAGE_BYTES` 调低单图字节上限。整份保存请求最多 50 MiB，Base64 编码会将图片体积增加约三分之一，重复使用的图片也计入文稿容量。超限时可压缩图片、拆分课件或先绑定媒体中心再导入。音视频、SVG 和其他图片格式仍需媒体服务。

使用远端上传或 CLI 时，在“我的文稿 → 媒体中心”绑定 Media API Key，也可使用本机私有密钥文件。

```bash
npm run xslide -- media-config --key-file <private-key-file>
npm run xslide -- upload --file picture.png
```

不要把密钥作为命令参数。还可在服务启动前设置 `XSLIDE_MEDIA_API_KEY_FILE`（推荐）或
`XSLIDE_MEDIA_API_KEY`；这些环境变量仅在没有本机凭据文件时作为初始值。
Media 的 API 和公开地址分别由 `XSLIDE_MEDIA_API_BASE`、`XSLIDE_MEDIA_PUBLIC_BASE` 指定。

远端上传结果的 `asset.publicUrl` 写入图片 `src`、背景图片或 poster。智能体新增资源不接受 `blob:`、
`data:`。远端上传前，后端按图片和 poster 的真实字节统一优化，浏览器和 CLI 使用同一路径。

- PNG、JPEG、AVIF 和静态 GIF 转 WebP，透明度保留，并按方向信息旋正；
- 最长边默认 2560 像素，WebP 质量 84，不放大小图；
- 已达尺寸要求的 WebP 不重复编码，多帧 GIF/WebP 保留原文件；
- BMP 保留原格式，SVG 继续使用独立上传类型；音视频保持流式上传；
- 默认最多解码 4000 万像素，错误图片拒绝上传。

通过 `XSLIDE_IMAGE_MAX_DIMENSION`、`XSLIDE_IMAGE_WEBP_QUALITY`、`XSLIDE_IMAGE_MAX_PIXELS`
调整策略；上传返回 `optimization`，可比较原大小、输出大小和尺寸。输出大小取决于图片内容，
不能保证每张图变小。已有文稿中的公开链接不会自动重新下载或批量替换。

预览使用已构建的正式播放器和当前 JSON，PNG 宽度为 320–2048，默认 1600。缺省输出动画终态；
`preview --step 0` 可查看指定页面的初始动画状态。返回实际 `stepIndex`、资源问题和粗略越界元素
列表。资源下载失败会报错或列出问题；网页组件没有宿主注册表时依照播放器显示 poster 或占位，
视频和音频不自动播放。PNG 不是组件交互或转场过程录像。

## 连接与错误恢复

服务只监听 `127.0.0.1`，验证 Host、Origin、浏览器 Cookie 和 CLI 的随机 Bearer 令牌。
CLI 从本机 `runtime.json` 读取令牌，浏览器不会收到这个令牌。远端网页不能提交智能体命令。
打开多个编辑器时，`status` 返回编辑器 ID，后续命令加 `--editor <id>`，避免误操作其他页面。

命令由浏览器长轮询接收，服务默认 30 秒返回超时，同一个 request ID 不重复派发；
`--request-id <uuid>` 可显式指定。超时返回 `outcome: unknown` 后，先执行：

```bash
npm run xslide -- receipt --id <request-id>
npm run xslide -- state
```

核对实际结果后再决定下一步，不要换一个 ID 盲目重试修改。服务在内存保留已结束回执最多
10 分钟，重启后不保留回执，文稿文件继续保留。浏览器执行后若暂时无法交回结果，只重发原结果。

## 架构与决策

```mermaid
flowchart LR
  Agent["智能体 / CLI"] --> Local["127.0.0.1 本地服务"]
  Local --> Queue["去重命令与长轮询"]
  Queue --> Editor["浏览器 / Pinia / 撤销"]
  Editor --> JSON["正式文稿 JSON"]
  JSON --> Files["本机文稿文件 / revision"]
  JSON --> Player["正式播放器 / PNG 预览"]
  Local --> Optimizer["图片优化 / WebP"]
  Optimizer --> Media["远端 Media / 公开链接"]
```

### ADR-L01：本机文件保存，复用现有文稿 API

状态：已实现。原本地配置依赖未运行的临时数据库；此次采用单进程文件存储和原子重命名，
保留 revision 检查及软删除。相比额外维护 PostgreSQL 或引入 SQLite，启动成本低，前端继续复用
云文稿管理流程。代价是面向单机、单进程使用，不承担多人共享和跨设备同步。

### ADR-L02：在活动编辑器内执行命令并复用播放器

状态：已实现。采用带指纹的结构化批操作、命令回执和原生撤销，以保证人工编辑与智能体修改可
交替进行。直接改文稿文件无法更新活动浏览器或产生一致的撤销记录；独立无头排版器会形成第二套
视觉规则，因此都未采用。代价是需要打开浏览器，且组件预览受实际宿主注册能力限制。

### ADR-L03：在共享上传入口优化图片

状态：已实现。使用 Sharp 处理受尺寸和像素数限制的图片，避免浏览器和 CLI 策略分叉；
多帧图片保持原字节，BMP 兼容原有上传能力。代价是服务器需要原生 Sharp 依赖，并在图片上传时
使用有限内存。生产升级须安装更新后的依赖；本地部署本身不会发布云后端。

## 验证和当前外部依赖

运行 `npm run test:local`、`npm run test:editor`、定向 ESLint、`npm run type-check`、
`npm run build-only`、`npm run check:docs` 和 `git diff --check`。真实浏览器还需检查读状态、
批量修改、一次撤销/重做、连续修改、PNG 与页面画面、保存重开，以及过期指纹拒绝。

2026-11-06 本机验收：9 项本地服务/上传测试、13 项编辑器测试、类型检查、定向 ESLint、
播放器与前端构建、文档链接及 diff 空白检查通过。ESLint 保留文稿管理器原有的 4 项
`no-alert` 警告，前端构建保留大包提示。真实 Chrome 验证了整批撤销/重做、失败批不生效、
人工编辑后的指纹冲突与历史保留、连续命令、保存重开、后台停止和重建启动；PNG 的动画
第 0/1 步具有不同的正确画面，返回的资源问题与越界列表为空。上传集成测试使用本机测试 Media；
真实远端验收另列如下。

2026-11-06 已恢复 `media.kjxs.site`：阿里云网关增加独立的 Media HTTPS 入口，使用现有
`kjxs.site` 通配证书，经 WireGuard 转发到腾讯云 `10.66.0.2:8080`；上游 Host 使用已有的
`media.kjxs.top` Caddy 路由。网关配置保存在 `/srv/gateway/nginx/conf/media.kjxs.site.conf`，
原有全部配置和未提交补丁已备份到 `/var/backups/gateway/before-media-20261106T011556Z`。
Nginx 配置检查和热重载通过；Media 两个服务及 Caddy 持续运行。HTTP 返回 308 跳转，
HTTPS 在启用证书校验时返回 200，匿名管理 API 仍返回 401。

本机已用现有 API Key 完成绑定，凭据仅存于忽略提交的本机私有数据目录。真实上传将
99,679 字节的 PNG 转为 25,538 字节的 WebP（1600 × 900，体积减少约 74.4%）。
返回的 `media.kjxs.site` 外链可匿名读取，Content-Type 为 `image/webp`，Range 请求返回 206
且字节正确。Chrome 中的两处图片均完成加载；智能体以该外链插入图片并生成 1600 × 900 PNG
预览，资源问题和越界列表为空。文稿“Media 远端联调验收”已保存，供本机查看。
