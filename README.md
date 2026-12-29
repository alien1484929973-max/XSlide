<img src="./public/xslide.svg" width="54" height="54" alt="" />

# XSlide

**独立的课件制作与放映应用**　[教师使用指南](./README_zh.md) · [开发指南](./docs/development-guide.md) · [更新与迁移](./docs/xslide.md)

打开已有 PPTX，编辑文字、表格、图表和动画，在同一应用里完成放映。使用本机文稿库管理不同班级的副本，或导出可继续编辑的 `.xslide` 原稿。

## 在本机启动

使用 Node.js 24，在仓库根目录执行以下命令。

```sh
npm ci
npm run local:start
```

打开 [XSlide](http://127.0.0.1:5190/)。本机模式无需数据库，按 Ctrl / Command + S 保存。课后可用 `npm run local:stop` 停止服务。更新源码后，先停止服务，再执行 `npm run local:start -- --rebuild`。

| 用途 | 选择 |
| --- | --- |
| 下次继续备课 | 保存到“我的文稿”，或导出 XSlide 原稿。旧版 `.pptist` 可以导入 |
| 改已有 WPS 课件 | 单独打开 PPTX，修改后选[保留原版](./docs/pptx-fidelity.md)。在个人电脑上可勾选保留原件，下次继续编辑 |
| 重排版后交给 WPS 或 PowerPoint | 导出标准版 PPTX，检查逐页兼容提示。复杂动画和图表可能有差异 |
| 只展示静态版面 | 导出纯图版 PPTX、图片，或打印为 PDF |
| 移交给其他系统 | 导出 JSON，按[播放器使用指南](./docs/presentation-player-usage.md)验证版本和外部资源 |

本机文稿默认保存在 `backend/data/local-editor/documents/`，不随 Git 同步。未绑定媒体中心时，本机可直接保存 PNG、JPEG 和 WebP。图库、AI 和外部媒体可能需要联网，服务和配置见[本机模式](./docs/local-agent-editor.md)。

## 从 XClass 教师端打开

使用已内置 XSlide 的 XClass Windows 教师端，可在 **我的资源 → 发现插件 → XSlide 课件接入 → 安装** 后直接点 **打开 XSlide**，无需单独启动应用。浏览器版请先按上文启动本机 XSlide，再通过相同入口连接。两种方式都默认不安装接入插件。

插件连接教师节点的文稿库。独立打开时仍使用自己的文稿库。可通过文件在两者之间转移课件。卸载插件会保留教师文稿。课程项目和学生记录由 XClass 单独管理。

## 开发

```sh
npm test
npm run build
npm run verify:player-package
npm run check:docs
```

`main` 用于独立开发。编辑器位于 `src/`，文稿与动画规则位于 `packages/presentation-core/`，播放器位于 `packages/presentation-player/`，本机和云端服务位于 `backend/`。详细说明见[工程文档](./docs/README.md)。

## English

XSlide is a standalone slide editor and presenter. Run `npm ci` and `npm run local:start`, then open [the local editor](http://127.0.0.1:5190/). Import a PPTX or legacy PPTist file, edit and present it, and keep a native `.xslide` source for future revisions. External media and optional online tools require their respective services.

## 来源与许可

XSlide 基于 [PPTist](https://github.com/pipipi-pikachu/PPTist) 独立维护。上游版权归原作者所有。

[AGPL-3.0](./LICENSE) · Copyright © 2020–PRESENT [pipipi-pikachu](https://github.com/pipipi-pikachu) and contributors.
