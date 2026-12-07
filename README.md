# GNG 活动日历

仅运行 RCT。活动配置来自 P4 RCT 分支的 CONFIG 分区 CSV，CNSBT `Event.xlsx` 仅按 ID 补充活动名称。提供日历、服务器筛选、时间线、运营统计、数据巡检及现有登录和集成。

## 数据规则

- `EVENT_CSV_DIR` 指向 `D:\P4\Branches\RCT\Config`。读取 13 类活动表的 `_CN`、`_BR`、`_EU`、`_ID`、`_SAC`、`_SG`、`_US` 文件；支持新英文字母后缀，但每个服务器必须有完整的 13 表。
- 规则对齐游戏服务端 `Server/backend/kd-services/eventservice/eventres.go`：每个服务器独立加载有后缀的表，不合并无后缀通用表，不跨服务器回退。CN 显示为国服。
- 读取 EventSetting、EventOverview、EventTask、EventTaskBravo、EventGacha、EventGachaBravo、EventRedeem、EventRedeemBravo、EventRedeemBravoCDNConfig、EventPromo、EventDeathPacification、EventNewbieAttendance、EventNewbieAttendanceReward。
- 同服务器同 Event ID 的相关子表聚合；EventPromo 与 EventDeathPacification 使用各自 ID 空间，避免与活动 ID 碰撞。重复任务、兑换、奖励和 CDN 行完整保存在 `configs` 中，辅助配置不单独生成活动。
- 日历主排期来自 EventSetting；仅存在于子表的活动使用首个活动子表排期并标出缺少 EventSetting。各表完整时间保留为服务器当地时间，不转为浏览器时区；排期不一致会标记，详情可查看每张表的独立时间和原始字段。
- 名称优先使用 CNSBT Excel 的 EventSetting 活动备注；独立 ID 空间仅匹配对应工作表。Excel 不新增活动、不覆盖日期或类型。名称未找到时显示表名/ID 并标记，不猜测文本键含义。
- 前端默认显示国服，支持切换单服或全部服务器。收藏、期数和变更比较按服务器与 ID 空间隔离。SeaTalk/Alpha 集成只使用 `CALENDAR_DEFAULT_REGION`（默认 CN）。
- 签到表的 RewardID/Day 可查看；未继续解析其他奖励、道具或任务关联表，不能将未读取的奖励视为配置缺失。
- 30 秒检查文件变化。成功读取后保存 `data/activity-snapshot-rct-csv.json`；CSV 出错时保留上次结果并报告异常。旧 Excel/Sheets 快照不加载。名称 Excel 不可用只影响命名，不会阻止有效 CSV 加载。

## 启动

按 [SETUP.md](./SETUP.md) 准备 `.env`、RCT CSV 目录和 CNSBT 名称工作簿，然后执行：

```sh
npm ci
npm start
```

默认访问 `http://localhost:3000`。不开启登录时无需 Google 凭证，正式环境建议启用企业邮箱登录。

## 接口

| 路径 | 方法 | 用途 |
|---|---|---|
| `/api/calendar` | GET | RCT 分区活动，可选 `?region=CN` / `SG` 等；默认全部服务器 |
| `/api/environment-config` | GET | CSV 目录、名称 Excel 路径、各表行数和分区摘要 |
| `/api/event-upload` | POST | 管理员/Owner 上传名称 Event.xlsx，字段 `eventFile` |
| `/api/auth/session` | GET | 登录状态 |
| `/api/auth/google` | POST | Google ID token 登录 |
| `/auth/logout` | GET / POST | 退出登录 |
| `/api/admin/users` | GET | 管理员/Owner 查询用户 |
| `/api/admin/users/:accountId/role` | PATCH | 按角色权限更新用户角色 |
| `/callback` | POST | SeaTalk 回调 |
| `/api/seatalk-push` | POST | 文字推送，需要 `x-internal-key` |
| `/api/seatalk-image-push` | POST | 图片推送，需要 `x-internal-key` |
| `/healthz` | GET | 进程存活、CSV 读取状态、名称警告、快照及错误 |
| `/readyz` | GET | CSV 已加载或 CSV 专用快照可用时返回 200，否则 503 |

旧 `GET /api/data` 和 `POST /api/environment-config` 返回 410。数据接口默认 RCT，兼容 `env=rct`，其他环境返回 400。

上传前校验文件及 `EventSetting` 工作表，无效文件返回 400，不替换当前文件。有效文件保存为 `data/uploads/rct-Event.xlsx`。上传仅刷新名称映射；空名称工作簿不会清空 CSV 活动。CSV 不可用时拒绝上传，原名称表不变。

## 配置

完整模板见 [`.env.example`](./.env.example)。

- 服务与数据：`PORT`、`POLL_INTERVAL`（至少 30000 毫秒）、`EVENT_CSV_DIR`、`EVENT_EXCEL_PATH`、`CALENDAR_DEFAULT_REGION`。
- 登录：`GOOGLE_LOGIN_ENABLED`、`GOOGLE_LOGIN_CLIENT_ID`、`APP_SESSION_SECRET`、`GOOGLE_LOGIN_ALLOWED_EMAIL_DOMAINS`、`APP_OWNER_EMAILS`、`APP_SESSION_TTL_HOURS`。
- SeaTalk：`SEATALK_APP_ID`、`SEATALK_APP_SECRET`、`SEATALK_SIGNING_SECRET`、`SEATALK_GROUP_ID`。
- 知识库：`ALPHA_KNOWLEDGE_API_KEY`、`ALPHA_KNOWLEDGE_EXPERT_ID`、`ALPHA_KNOWLEDGE_CITATION_URL`。
- 图片和链接：`CALENDAR_PUBLIC_URL`、`CALENDAR_IMAGE_OUTPUT_PATH`、`CALENDAR_IMAGE_API_URL`、`PUPPETEER_EXECUTABLE_PATH`。
- 工作日推送：`PUSH_HOLIDAYS`、`PUSH_MAKEUP_WORKDAYS`；当前每日定时推送仍暂停。
- 出网代理：`HTTPS_PROXY` / `HTTP_PROXY`。

Sheets Client Secret、refresh token、Sheet ID 和 Google API 代理变量已无效。旧 `GOOGLE_CLIENT_ID` 仅作为网页登录 Client ID 的兼容回退。

## 维护与部署

`server.js` 管理 API、权限、CSV 轮询和集成；`csv-reader.js` 负责分区配置、名称映射与活动生成，`excel-reader.js` 保留上传工作簿校验；`public/` 为网页；`shared/` 为展示、筛选和统计；`lib/`、`config/` 管理会话、角色、日志及配置。

运行 `npm run check` 完成语法、单元及隔离服务器集成测试，测试不调用真实 Sheets 或发送消息。

向 `master` 推送触发 GitHub Actions：安装依赖、检查、上传发布包、SSH 执行 `ops/deploy.sh`。需要 Secrets：`SERVER_HOST`、`SERVER_USER`、`SERVER_SSH_KEY`，可选 `SERVER_PORT`、`SERVER_APP_DIR`。

服务器默认目录 `/opt/gng-activity-calendar`，PM2 进程名 `gng-activity-calendar`。发布保留 `.env` 和 `data/`。部署前必须先将完整分区 CSV 安装到服务器 `data/config/rct/` 或设置服务器的 `EVENT_CSV_DIR`。本机 D 盘不能被 Linux 直接读取；代码发布不会自动上传 CSV 或 Excel。预检会在替换旧代码前阻止缺失/无效 CSV 的发布；发布后验证 `/readyz` 与实际 CSV 加载成功。
