# GNG 活动日历

仅运行 RCT，活动数据唯一来源为 `Event.xlsx`。提供日历、时间线、筛选、运营统计、数据巡检、SeaTalk 推送及 Alpha Knowledge 同步。Google 企业邮箱登录独立保留。

## 数据流

1. 按优先级读取手动上传的 RCT 文件、`EVENT_EXCEL_PATH`、项目下的 `data/Event.xlsx`。
2. 从 `EventSetting` 读取 Event ID、名称、备注、起止日期，从类型工作表及 `EventOverview` 读取活动类型。
3. `/api/calendar` 为网页及集成提供统一数据。每隔 `POLL_INTERVAL` 检查 Excel 文件变化，通过 `calendar:update` 通知网页刷新。
4. 成功读取的数据保存到 `data/activity-snapshot-rct-excel.json`。文件暂时不可用时可使用此 Excel 专用快照，健康状态同时报告读取错误。

Google Sheets 数据源、授权脚本、解析器和 Google API 代理已移除。旧 `activity-snapshot-rct.json`、DEV 快照和 Sheets 配置不再加载；Sheets 独有活动、奖励及人工日期修正规则不会被带入 Excel 数据。当前 Excel 解析器不提取奖励明细，`rewards` 返回空数组，`rewardsAvailable: false` 表示未读取奖励，不计为奖励配置异常。

## 启动

按 [SETUP.md](./SETUP.md) 准备 `.env` 和 RCT 工作簿，然后执行：

```sh
npm ci
npm start
```

默认访问 `http://localhost:3000`。不开启登录时无需 Google 凭证，正式环境建议启用企业邮箱登录。

## 接口

| 路径 | 方法 | 用途 |
|---|---|---|
| `/api/calendar` | GET | RCT Excel 活动和数据源信息 |
| `/api/environment-config` | GET | 当前 Excel 路径、上传覆盖状态、读取摘要 |
| `/api/event-upload` | POST | 管理员/Owner 上传 Event.xlsx，字段 `eventFile` |
| `/api/auth/session` | GET | 登录状态 |
| `/api/auth/google` | POST | Google ID token 登录 |
| `/auth/logout` | GET / POST | 退出登录 |
| `/api/admin/users` | GET | 管理员/Owner 查询用户 |
| `/api/admin/users/:accountId/role` | PATCH | 按角色权限更新用户角色 |
| `/callback` | POST | SeaTalk 回调 |
| `/api/seatalk-push` | POST | 文字推送，需要 `x-internal-key` |
| `/api/seatalk-image-push` | POST | 图片推送，需要 `x-internal-key` |
| `/healthz` | GET | 进程存活、Excel 读取状态、快照及错误 |
| `/readyz` | GET | Excel 已加载或 Excel 快照可用时返回 200，否则 503 |

旧 `GET /api/data` 和 `POST /api/environment-config` 返回 410。数据接口默认 RCT，兼容 `env=rct`，其他环境返回 400。

上传前校验文件及 `EventSetting` 工作表，无效文件返回 400，不替换当前文件。有效文件保存为 `data/uploads/rct-Event.xlsx`。有效空工作簿会清空日历及 Excel 快照。

## 配置

完整模板见 [`.env.example`](./.env.example)。

- 服务与数据：`PORT`、`POLL_INTERVAL`（至少 30000 毫秒）、`EVENT_EXCEL_PATH`。
- 登录：`GOOGLE_LOGIN_ENABLED`、`GOOGLE_LOGIN_CLIENT_ID`、`APP_SESSION_SECRET`、`GOOGLE_LOGIN_ALLOWED_EMAIL_DOMAINS`、`APP_OWNER_EMAILS`、`APP_SESSION_TTL_HOURS`。
- SeaTalk：`SEATALK_APP_ID`、`SEATALK_APP_SECRET`、`SEATALK_SIGNING_SECRET`、`SEATALK_GROUP_ID`。
- 知识库：`ALPHA_KNOWLEDGE_API_KEY`、`ALPHA_KNOWLEDGE_EXPERT_ID`、`ALPHA_KNOWLEDGE_CITATION_URL`。
- 图片和链接：`CALENDAR_PUBLIC_URL`、`CALENDAR_IMAGE_OUTPUT_PATH`、`CALENDAR_IMAGE_API_URL`、`PUPPETEER_EXECUTABLE_PATH`。
- 工作日推送：`PUSH_HOLIDAYS`、`PUSH_MAKEUP_WORKDAYS`；当前每日定时推送仍暂停。
- 出网代理：`HTTPS_PROXY` / `HTTP_PROXY`。

Sheets Client Secret、refresh token、Sheet ID 和 Google API 代理变量已无效。旧 `GOOGLE_CLIENT_ID` 仅作为网页登录 Client ID 的兼容回退。

## 维护与部署

`server.js` 管理 API、权限、Excel 轮询和集成；`excel-reader.js` 负责工作簿校验和活动生成；`public/` 为网页；`shared/` 为展示、筛选和统计；`lib/`、`config/` 管理会话、角色、日志及配置。

运行 `npm run check` 完成语法、单元及隔离服务器集成测试，测试不调用真实 Sheets 或发送消息。

向 `master` 推送触发 GitHub Actions：安装依赖、检查、上传发布包、SSH 执行 `ops/deploy.sh`。需要 Secrets：`SERVER_HOST`、`SERVER_USER`、`SERVER_SSH_KEY`，可选 `SERVER_PORT`、`SERVER_APP_DIR`。

服务器默认目录 `/opt/gng-activity-calendar`，PM2 进程名 `gng-activity-calendar`。发布保留 `.env` 和 `data/`。`/healthz` 仅验证进程存活；首次切换 Excel-only 时还应检查 `/readyz` 及读取摘要，确认服务器已有 RCT 工作簿。
