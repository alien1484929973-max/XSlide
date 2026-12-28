# XSlide Cloud API

这是 XSlide 的单用户云文稿服务，使用 Node.js HTTP API 和 PostgreSQL，提供登录、文稿
CRUD、revision 冲突保护、媒体凭据管理和媒体流式上传代理。

完整开发流程见 [`docs/development-guide.md`](../docs/development-guide.md)，生产部署见
[`DEPLOYMENT.md`](../DEPLOYMENT.md)。

无需数据库的本地文稿模式使用 `npm run local:start`，详见
[本地编辑器与智能体控制](../docs/local-agent-editor.md)。它复用文稿与媒体 API，由独立的
`local-server.mjs` 启动，本节其余数据库和登录配置仍适用于云后端。

## 本地启动

1. 准备 PostgreSQL 数据库和具有建表权限的本地账号。
2. 将 [`local.env.example`](./local.env.example) 复制为被 Git 忽略的 `local.env`，替换所有
   占位值。
3. 把 `local.env` 导入当前终端环境；后端不会自动读取 `.env`。
4. 在仓库根目录运行 `npm run cloud-server`。
5. 请求 `GET http://127.0.0.1:3175/api/cloud/health`，应返回 PostgreSQL healthy 状态。

服务启动时会创建或补齐表结构。首次启动且用户表为空时，必须提供有效的
`XSLIDE_ADMIN_PASSWORD_HASH`。

## 环境变量

同名配置优先读取 `XSLIDE_*`，未设置时兼容 `PPTIST_*`。同一项配置可使用直接值或文件路径时，
新前缀优先于旧前缀，同一前缀内优先使用直接值。配置文件默认从 `/etc/xslide-cloud/` 读取，
仅当文件不存在时回退到 `/etc/pptist-cloud/` 下的同名文件。

### 本地编辑器

运行 `npm run xslide -- status` 或 `node scripts/xslide.mjs status` 检查本地编辑器连接。
安装命令行入口后也可使用 `xslide status`。旧的 `npm run agent -- status` 和
`node scripts/agent.mjs status` 仍可用，命令参数、JSON 返回值及本地协议保持一致。

- `XSLIDE_LOCAL_PORT` 默认使用 `5190`，仅监听回环地址。
- `XSLIDE_LOCAL_DATA_DIR` 默认使用 `backend/data/local-editor`，服务与 CLI 需指向同一目录。
- `XSLIDE_LOCAL_FRONTEND_DIR` 默认使用 `.build/frontend`。
- `XSLIDE_MEDIA_API_KEY` 或 `XSLIDE_MEDIA_API_KEY_FILE` 可提供初始媒体配置。
- `XSLIDE_AI_BASE_URL`、`XSLIDE_AI_MODEL` 与 `XSLIDE_AI_API_KEY` 或
  `XSLIDE_AI_API_KEY_FILE` 可提供初始模型配置。已保存的本地配置优先。

### HTTP 与登录

- `XSLIDE_CLOUD_HOST`：监听地址，默认 `127.0.0.1`。
- `XSLIDE_CLOUD_PORT`：监听端口，默认 `3175`。
- `XSLIDE_ALLOWED_ORIGIN`：允许执行写请求的前端 Origin；生产环境必须使用公开 HTTPS
  Origin，本地值通常为 `http://127.0.0.1:5173`。
- `XSLIDE_ADMIN_USERNAME`：初始用户名，默认 `alien`。
- `XSLIDE_ADMIN_PASSWORD_HASH`：`scrypt$salt$key` 格式密码哈希；用户表为空时必填。
- `XSLIDE_SESSION_DAYS`：Session 有效天数，默认 7。
- `XSLIDE_MAX_BODY_BYTES`：普通 JSON 请求体上限，默认 50 MiB。媒体上传使用独立流式路径。

### PostgreSQL

- `XSLIDE_DATABASE_URL`：直接提供 PostgreSQL URL；存在时优先使用。
- `XSLIDE_DATABASE_URL_FILE`：保存 PostgreSQL URL 的文件，生产默认
  `/etc/xslide-cloud/database-url`。
- `XSLIDE_DB_POOL_MAX`：连接池上限，默认 5，代码限制为 1 至 10。

备份脚本生成 `xslide-时间戳-进程号.dump`。`XSLIDE_BACKUP_RETENTION` 默认为 30，
同目录下沿用旧命名的 `pptist-时间戳-进程号.dump` 也计入留存数量。

生产环境优先使用只有服务账号可读、权限为 `0600` 的 URL 文件。升级历史 SQLite 部署时，
仅一次性运行 `scripts/migrate-sqlite-to-postgres.mjs`；当前服务不再以 SQLite 运行。

### 媒体服务

- `XSLIDE_MEDIA_CREDENTIAL_SECRET`：直接提供至少 32 个字符的媒体凭据加密密钥。
- `XSLIDE_MEDIA_CREDENTIAL_SECRET_FILE`：从文件读取上述密钥，生产默认
  `/etc/xslide-cloud/media-credential-secret`。
- `XSLIDE_MEDIA_API_BASE`：带鉴权的媒体 API 基址，例如 `https://media.example.com/api`。
- `XSLIDE_MEDIA_PUBLIC_BASE`：媒体公开访问源，例如 `https://media.example.com`。
- `XSLIDE_MEDIA_MAX_IMAGE_BYTES`、`XSLIDE_MEDIA_MAX_SVG_BYTES`、
  `XSLIDE_MEDIA_MAX_AUDIO_BYTES`、`XSLIDE_MEDIA_MAX_VIDEO_BYTES`：各媒体类型上传上限。
- `XSLIDE_EXPORT_IMAGE_MAX_BYTES`：PPTX 导出时单张外链图片的下载上限，默认 25 MiB。
- `XSLIDE_EXPORT_IMAGE_TIMEOUT_MS`：PPTX 导出时外链图片的下载超时，默认 15000 毫秒。
- `XSLIDE_IMAGE_MAX_DIMENSION`：上传图片最长边，默认 2560，范围 256–8192。
- `XSLIDE_IMAGE_WEBP_QUALITY`：静态图片 WebP 质量，默认 84，范围 1–100。
- `XSLIDE_IMAGE_MAX_PIXELS`：图片解码像素上限，默认 40000000，最高 100000000。

新上传默认使用 `xslide/` 媒体前缀。已保存的云文稿沿用既有的 `media_prefix`，
历史文稿中的资源链接保持原样。

图片和 poster 在上传到 Media 前统一优化，返回 `asset.optimization`；多帧 GIF/WebP、已达尺寸
要求的 WebP 和 BMP 保留原字节，SVG 独立上传，音视频仍使用流式代理。新增 Sharp 原生依赖，
升级云后端前需安装更新后的依赖。本地部署不会自动更新云后端。

API Key 由登录用户在文稿管理器中绑定。浏览器不会收到已保存的明文；服务端验证后使用
AES-256-GCM 加密，只把密文写入 PostgreSQL。凭据密钥丢失后，需要重新绑定 API Key。

## 数据与并发

- `users` 保存 scrypt 密码哈希；
- `sessions` 只保存 Session Token 的 SHA-256 哈希；
- `presentations.content_json` 保存正式文稿 JSONB；
- `presentations.revision` 实现乐观锁，旧 revision 保存返回 HTTP 409；
- 删除文稿会写入 `deleted_at`，属于软删除；
- `user_media_credentials` 保存加密的媒体 API Key。

## 主要 API

- `GET /api/cloud/health`
- `POST /api/cloud/auth/login`
- `POST /api/cloud/auth/logout`
- `GET /api/cloud/auth/me`
- `GET /api/cloud/export/image?source=...`
- `GET|PUT|DELETE /api/cloud/media/settings`
- `GET|POST /api/cloud/documents`
- `GET|PUT|PATCH|DELETE /api/cloud/documents/{id}`
- `POST /api/cloud/documents/{id}/duplicate`
- `PUT /api/cloud/documents/{id}/media`

写请求会校验 `Origin`。外链图片下载接口要求登录，且只访问经 DNS 校验的公网 HTTP(S)
图片，禁止本机、内网、保留地址和非常用端口，并限制重定向、响应大小和超时。生产反向代理
应保留正确的 Origin、客户端 IP，并为媒体上传设置合适的请求体上限、关闭请求体缓冲、增加
读写超时。

## 安全约束

不得提交数据库 URL、真实密码哈希、Session、媒体 API Key、凭据密钥、数据库备份或运行时
数据。真实 `backend/*.env`、`backend/data/` 和 `backend/uploads/` 已被 `.gitignore` 排除；
示例配置只允许无效占位值。
