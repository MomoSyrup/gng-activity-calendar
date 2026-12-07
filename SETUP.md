# 初始化与部署

## 1. 环境与服务配置

安装 Node.js（要求 `>=20.20 <25`，CI 使用 `.nvmrc`），执行 `npm ci`。将 `.env.example` 复制为 `.env`。

```env
PORT=3000
POLL_INTERVAL=30000
EVENT_EXCEL_PATH=D:\P4\Branches\CNSBT\Excel\Event.xlsx
```

Linux 上可设置 `EVENT_EXCEL_PATH=/opt/gng-activity-calendar/data/Event.xlsx`。不需要启用 Google Sheets API、配置 Sheet ID 或获取 refresh token。

本机当前使用 P4 CNSBT 文件。线上使用同步副本 `data/uploads/cnsbt-Event.xlsx`，由 RCT 的上传覆盖路径指向该文件；Linux 不能直接访问本机 D 盘。此次同步不包含后续 P4 自动同步。

手动同步可运行 `Sync CNSBT Event Excel` 工作流：将文件 Base64 分成两个小于 48 KB 的片段，临时保存到 `EVENT_EXCEL_UPLOAD_PART_1`、`EVENT_EXCEL_UPLOAD_PART_2` Actions secrets，以文件 SHA-256 作为工作流输入。流程会校验文件、备份配置、重启并验证活动数量，失败时恢复原配置。运行结束后删除这两个临时 secrets，勿将 Excel 内容提交到代码仓库。

文件优先级：RCT 的 `eventExcelOverridePath`（网页上传自动设置）→ `EVENT_EXCEL_PATH` → 项目下的 `data/Event.xlsx`。

已有 RCT 上传路径继续生效。取消上传覆盖时，由运维清空 `data/environment-config.json` 对应字段并重启。旧 Sheets 配置被忽略，下一次上传保存配置时清理。

## 2. Excel 格式

- 必需工作表为 `EventSetting`，前五行为表头/说明，第六行开始读取数据。
- 列顺序为 Event ID、名称、备注、开始日期、结束日期。
- 日期按 Excel 数值日期转换，缺失日期保留为空，供巡检提示。
- 可选类型表为 `EventTask`、`EventGacha`、`EventRedeem`、`EventGachaBravo`，从第六行的首列读取 Event ID。
- `EventOverview` 识别仅说明页活动；其余活动根据名称识别网页活动或标为其他活动。

活动名称优先使用备注，其次名称，再回退为 Event ID。当前不提取奖励明细。缺少 `EventSetting` 的文件会被拒绝；仅包含表头的有效工作簿表示活动为空。

## 3. Google 企业邮箱登录

登录独立保留，生产环境建议配置：

```env
GOOGLE_LOGIN_ENABLED=true
GOOGLE_LOGIN_CLIENT_ID=你的Web客户端ID
GOOGLE_LOGIN_ALLOWED_EMAIL_DOMAINS=garena.com,garena-external.com
APP_SESSION_SECRET=高强度随机字符串
APP_OWNER_EMAILS=负责人邮箱
APP_SESSION_TTL_HOURS=24
CALENDAR_PUBLIC_URL=https://你的域名
```

在 Google Cloud Console 创建 Web OAuth Client，将实际网页地址加入 Authorized JavaScript origins。服务校验 Google ID token，不需要 Client Secret 或 refresh token。旧 `GOOGLE_CLIENT_ID` 可作为登录 Client ID 的兼容回退。

启用登录时必须同时提供 Client ID 和会话密钥。Owner/Admin 可上传，普通用户只读。关闭登录可本地查看，但上传和用户管理仍需要具备权限的登录会话。

## 4. 启动与检查

运行 `npm start`，打开 `http://localhost:3000`。在数据巡检中确认 Excel 路径及读取数量。管理员可上传 `Event.xlsx`，文件字段 `eventFile`，服务固定保存到 `data/uploads/rct-Event.xlsx`。

运行 `npm run check` 验证代码和接口。

- `/healthz` 验证进程存活，`dataSource` 应为 `excel`。
- `/readyz` 验证数据可用性，无有效 Excel 或 Excel 专用快照时返回 503。
- `lastPollError` 表示最近读取失败，`usingSnapshot=true` 表示使用 Excel 历史快照。
- 新快照为 `data/activity-snapshot-rct-excel.json`；有效空工作簿也会更新快照，避免旧活动恢复。
- 旧 `activity-snapshot-rct.json` 和 DEV 快照不会加载。

## 5. 可选集成

SeaTalk：配置 `SEATALK_APP_ID`、`SEATALK_APP_SECRET`、`SEATALK_SIGNING_SECRET`，可选 `SEATALK_GROUP_ID`。推送接口的 `x-internal-key` 等于签名密钥。每日定时推送仍暂停；工作日规则为 `PUSH_HOLIDAYS`、`PUSH_MAKEUP_WORKDAYS`。

Alpha Knowledge：配置 `ALPHA_KNOWLEDGE_API_KEY`，可选 `ALPHA_KNOWLEDGE_EXPERT_ID`（默认 7420）和 `ALPHA_KNOWLEDGE_CITATION_URL`。

图片渲染：安装 Chromium，按需设置 `PUPPETEER_EXECUTABLE_PATH`、`CALENDAR_IMAGE_OUTPUT_PATH`、`CALENDAR_IMAGE_API_URL`、`CALENDAR_PUBLIC_URL`。现有渲染脚本需要可访问的日历接口；开启网页登录时，其内部认证链路须另行配置或修复。

## 6. 服务器发布

初次安装可使用 `ops/bootstrap-server.sh`，准备 Node.js、PM2、Nginx、rsync。默认目录 `/opt/gng-activity-calendar`，进程名 `gng-activity-calendar`。

GitHub Secrets：`SERVER_HOST`、`SERVER_USER`、`SERVER_SSH_KEY`，可选 `SERVER_PORT`（默认 22）、`SERVER_APP_DIR`。

将生产 `.env` 和 RCT Excel 放到服务器，推送 `master` 后 Actions 自动检查、SSH 发布及重启 PM2，保留 `.env` 和 `data/`。Nginx 模板见 `ops/nginx/gng-activity-calendar.conf`。

切换 Excel-only 不会自动上传本地 Excel。发布前确认服务器的 RCT 上传文件或 `EVENT_EXCEL_PATH` 有效，发布后检查 `/healthz`、`/readyz` 和活动内容。可移除旧 Sheets 配置变量，保留网页登录所需配置。
