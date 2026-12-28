# XSlide 构建与既有部署说明

`main` 只用于日常开发。下列路径记录历史云端服务，供维护已有部署时核对。工程改名不会更名系统账户、数据库、主机目录或后台服务。本机独立使用见[本地编辑器](./docs/local-agent-editor.md)。新环境使用 `XSLIDE_*`，旧环境保留 `PPTIST_*` 回退。默认配置文件位置见[后端说明](./backend/README.md)。

- 历史云端目录：`/srv/pptist`
- 前端源码：项目根目录的 `src/`、`public/` 和 `packages/`
- 后端源码：`/srv/pptist/backend`
- 统一生产目录：`/srv/pptist/dist`
- 前端生产文件：`/srv/pptist/dist/public`
- 播放器离线包与指南：`/srv/pptist/dist/public/downloads`
- 后端生产文件：`/srv/pptist/dist/backend`
- 环境配置：`/etc/pptist-cloud.env`
- PostgreSQL URL：`/etc/pptist-cloud/database-url`（`0600 pptist-cloud:pptist-cloud`）
- PostgreSQL 数据库：`pptist`，最小权限账号 `pptist_app`
- PostgreSQL 备份：`/var/backups/pptist-cloud/*.dump`
- 媒体凭据加密密钥：`/etc/pptist-cloud/media-credential-secret`（`0600 pptist-cloud:pptist-cloud`）

```bash
cd /srv/pptist
npm ci
npm run clean
npm test
npm run build
npm run verify:player-package
```

`npm run build` 会重新生成 `xslide-presentation-player` 压缩包、`SHA256SUMS.txt` 和使用指南。部署后可从 `/downloads/` 下载；不要手工复用 `release/` 或旧 `dist/` 中的历史产物。

Nginx 直接提供 `dist/public`，`/api/cloud/` 转发到 `127.0.0.1:3175`。`pptist-cloud.service` 与备份定时器均依赖 PostgreSQL 18；备份使用 `pg_dump` 自定义格式，生产目录不再保留 SQLite。项目不使用 `/opt`、`/www/wwwroot`、`releases` 或 `current`。

媒体上传通过 `/api/cloud/documents/{id}/media` 流式代理。生产环境必须设置：

```text
XSLIDE_MEDIA_CREDENTIAL_SECRET_FILE=/etc/pptist-cloud/media-credential-secret
XSLIDE_MEDIA_API_BASE=https://media.kjxs.site/api
XSLIDE_MEDIA_PUBLIC_BASE=https://media.kjxs.site
```

对应的 Nginx `/api/cloud/` 代理需要允许目标视频大小，并关闭请求体缓冲：

```nginx
client_max_body_size 2g;
proxy_request_buffering off;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```
