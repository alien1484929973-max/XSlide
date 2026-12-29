# XSlide 独立维护与旧文件迁移

[独立仓库](https://github.com/alien1484929973-max/XSlide) · [使用指南](../README_zh.md) · [开发指南](./development-guide.md)

## 从哪里开始

日常在 `main` 开发。原有 `master` 与 `integration/xslide-upstream` 保留，前者有自动部署工作流。集成基线为 `8d146b2a`，此前的上游合并记录见[单独报告](./upstream-integration.md)。独立应用使用原有编辑器、播放内核和文稿服务，无需启动 XClass。没有新建插件系统或迁移课程项目。

```sh
git clone https://github.com/alien1484929973-max/XSlide.git
cd XSlide
npm ci
npm run local:start
```

打开 [本机文稿库](http://127.0.0.1:5190/)。`npm run local:status` 显示运行地址，`npm run local:stop` 停止本机服务。修改源码后先停止，再执行 `npm run local:start -- --rebuild`。本机模式不需要 PostgreSQL。

## 如何保留原有课件

1. 保留旧工程和旧文稿库备份。新目录不会自动复制数据库、密码或课件。
2. 旧应用中的单份课件可导出为 JSON 或 `.pptist`。在新应用中先新建空文稿，打开左上角 XSlide 菜单，再选择对应的文件。旧库和新库使用相同端口时请分别启动。
3. 旧版标准 PPTX 如带互动原稿，可以选择恢复原稿。若已在 WPS 中做过修改，选择读取版面并保存为另一份文稿。两份内容不会自动合并。
4. 核对页数、讲者备注、隐藏页、动画和媒体。按 Ctrl / Command + S 保存，再从“我的文稿”重新打开。新原稿可以按全部、单页或自定义范围导出。
5. 本机课件位于 `backend/data/local-editor/documents/`，也可经 `XSLIDE_LOCAL_DATA_DIR` 指定本机数据根目录。同一数据目录同时只运行一个实例。使用旧数据目录时，先停止旧服务、备份并确认配置。运行文件、令牌和媒体凭据不得随文稿分享。

| 格式 | 新版行为 |
| --- | --- |
| `.xslide` | UTF-8 JSON 文稿，当前 schema 6，支持继续编辑和直接播放。文件可读且包含备注，外部媒体保持引用 |
| `.pptist` | 仅作兼容导入，模板入口也支持。旧应用不能直接打开新后缀 |
| `.json` | 结构化交换格式，导出时检查资源可移植性 |
| [保留原版 PPTX](./pptx-fidelity.md) | 普通 PPTX 完整打开后按支持范围回写副本。默认关闭前导出。本机和教师端可选择在当前浏览器保留原包与快照 |
| 标准 PPTX | 仅写一份 `xslide/presentation.json`。读取时优先该路径，不存在时兼容 `pptist/presentation.json`。新版原稿损坏时明确报错 |
| 纯图版 PPTX | 只含静态页面图片，无可恢复的网页原稿 |
| 二进制 `.ppt` | 先在 WPS 或 PowerPoint 中另存为 PPTX |

旧版播放器无法直接提取新路径中的原稿。需要以网页方式播放时应更新到本仓库构建的播放器。外部互动实现仍由原项目提供，单独导入课件不会附带项目源码或学生记录。

## 维护入口

| 用途 | 当前名称或位置 |
| --- | --- |
| 应用、文稿规则、播放器 | `xslide`、`@xslide/presentation-core`、`xslide-presentation-player` |
| 本机命令 | `npm run xslide -- help`，旧 `npm run agent -- help` 仍可用 |
| 本机和云端配置 | `XSLIDE_*` 优先，未配置时读取对应 `PPTIST_*`。连接文件、原会话与已保存的媒体地址保留兼容 |
| 生产构建 | `npm run build` 生成 `dist/`，不包含本机文稿、运行设置和私有环境文件 |
| 播放器制品 | `release/xslide-presentation-player-0.3.0.tgz` 与 `SHA256SUMS.txt`。保留当前开发版本号，未发布到 npm |

独立维护与离线使用的范围不同。在线图库、模板式 AIPPT 和文本改写默认仍调用原有工具服务 `https://server.pptist.cn`。需要替换服务时，在构建前用 `VITE_XSLIDE_TOOLS_BASE` 指定兼容的基础地址，接口前缀为 `/tools/`。不要在此变量中放入密钥。独立“AI 创作”工作区使用[单独的模型设置](./ai-workspace.md)。未绑定媒体中心时，本机支持将 PNG、JPEG、WebP 原图写入文稿。其他媒体上传和远程素材仍需要网络，配置见[后端说明](../backend/README.md)。

## 本次核验

- 运行 `npm test` 验证文稿、播放器、编辑器和本地服务。文件回归覆盖旧稿、范围导出、未来版本拒绝和旧 PPTX 原稿兼容。运行 `npm run verify:player-package` 检查隔离安装。
- 本机临时文稿库配合 Chrome 检查保存、重启恢复、名称筛选、改名、复制、取消删除、单页导出和整份原稿回读。模板服务使用模拟响应验证失败保留原稿、成功追加和整批撤销。
- Chrome 检查双窗口同场动画及各场隔离，WPS 桌面只读复核样本文稿的隐藏页和组合动画触发。未验证实际云库、外部模型服务、所有 Office 版本或真实课堂。
