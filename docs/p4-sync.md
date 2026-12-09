# P4 自动同步

线上在“数据检查 → Source”提供“立即同步 P4”，仅管理员和 Owner 可操作。Windows 代理每 15 秒检查任务，线上每 5 分钟安排一次版本检查；重复点击合并为一个任务。网页刷新只更新显示，点击同步按钮才会请求读取 P4。

数据范围固定为 `//KD/Branches/RCT/Config/<活动表>_<分区>.csv` 和 `//KD/Branches/CNSBT/Excel/Event.xlsx`。CN 对应国服，其他分区来自文件后缀。代理读取已提交版本，不读取未提交的本地修改，也不执行 `p4 sync`，不会覆盖工作区。所有文件固定到同一提交上界，并记录各自的实际文件修订号。

竞技场额外同步 `ArenaEvent`、`ArenaRewardGroup`、`ArenaPointBonusStrategy`、`ArenaPointCapStrategy`、`ArenaCommonConfig` 五张 CSV。每张表优先使用 `<表名>_<分区>.csv`，没有对应分区时使用 `<表名>.csv`。空的分区表仍覆盖通用表；损坏的分区表会阻止同步。通用主表会为全部已有服务器生成活动，分区之间不合并行。现有 Event 系列表继续使用各自的分区配置。

竞技场按独立的活动 ID 分组，主排期只取 `ArenaEvent`；奖励和积分策略按 ID 关联，通用配置附在每一期详情中。截图对应的主表没有活动名称列，因此使用“竞技场活动”并按时间显示期数，不套用 Event.xlsx 中恰好相同的 ID 名称。已启用竞技场后，缺表或旧代理提交不含竞技场的数据包会被拒绝并保留原数据。

好友分身额外同步 `BotMateEvent`、`BotMateEventReward`、`BotMateCommonConfig`、`BotMateCharacter`、`BotMateClassPool` 五张 CSV，同样逐表优先分区文件，缺少分区文件时使用通用文件。主排期只取 `BotMateEvent`，奖励按 EventID 关联，角色、职业池和通用配置附在每期详情；这些辅助表不会生成活动。好友分身使用独立的 BotMate ID 空间，名称显示“好友分身活动”，避免与 Event 或 Arena 的相同 ID 串联。已启用后不接受缺失整组好友分身文件的旧代理数据包；缺表、损坏的分区覆盖均保留此前成功数据。

Windows 代理使用本机 P4 登录，通过专用 SSH 密钥连接线上；服务器将该密钥限制为同步桥接命令，禁用终端、端口转发及普通命令。主机指纹固定在本地配置中。P4 密码和票据不会上传；配置文件、密钥和业务数据均放在被 Git 忽略的 `data/` 下。

网页活动读取 RCT 的 `URLConfig_<分区>.csv`，只接入 `Type=99` 的记录，使用独立的 URLConfig ID 空间；问卷、banner、社群等其他类型不进入活动日历。沿用游戏 miscservice 的分区读取方式，不回退到 `URLConfig.csv` 或 `.base.csv`。全部分区文件必须齐全，空分区文件表示该区没有网页活动。名称优先按 ID 读取 CNSBT `URLConfig.xlsx` 的策划备注，缺失时读取 RCT `URLConfig.xlsx`；Excel 不生成活动、不覆盖 CSV 排期。两个名称工作簿与 CSV 一起固定版本、校验哈希并原子同步，分别保存为 `URLConfig.CNSBT.xlsx`、`URLConfig.RCT.xlsx`。详情保留链接、语言、渠道、等级和完整 CSV 字段；渠道限制只展示原配置，不额外代替区服筛选。

线上先校验文件清单、哈希、分区完整性、CSV 和名称 Excel，再原子切换整套数据指针。失败保留原数据，任务超过 10 分钟会释放锁。保留最近 3 套成功数据。已启用 P4 数据集时，名称 Excel 也由 P4 管理，网页上传会提示改为提交 CNSBT Excel 后同步。

## 活动组合分类

同一区服、同一活动 ID 下，说明页（EventOverview）＋任务（EventTask）＋兑换（EventRedeem）合并显示为“荣耀挑战活动”，详情注明“荣耀挑战＝说明页＋任务＋兑换”。只有兑换、兑换＋说明页显示“兑换活动”；只有任务、任务＋说明页显示“任务活动”。EventRedeemBravo 属于“带出活动”，与说明页组合时仍显示“带出活动”，不作为荣耀挑战的兑换组成；EventRedeemBravoCDNConfig 仅补充配置，不单独生成活动类型。只有说明页时显示“仅说明页”；其他玩法附带的说明页不再单列“仅说明页”标签。EventTaskBravo 仍按里程碑活动处理。分类不改变 CSV 原始配置、活动 ID、名称或排期。

## 运行要求

- 这台电脑已开机且用户已登录 Windows；睡眠、关机期间无法同步。
- 公司网络或 VPN 可以访问 P4，并且 P4 登录票据有效。
- P4 登录过期时，在 P4V 重新登录或运行 `p4 login`，然后点击“立即同步 P4”；也可以等待下一次自动检查。
- 页面显示代理在线状态、最近成功检查时间、当前 CL、数据更新时间和失败原因。最近成功检查也包含“版本未变化”的检查。

## 安装和维护

1. 部署包含同步功能的代码。
2. 在本机生成专用 RSA 私钥（保存在 `data/p4-agent/agent-key.pem`）；将 SSH 公钥和 PEM 公钥分别设置为临时 GitHub Secrets `P4_AGENT_PUBLIC_KEY`、`P4_AGENT_ENCRYPTION_KEY`。
3. 手动运行 `Provision P4 Sync Agent`。工作流使用现有部署权限安装受限公钥，将连接信息加密为短期 artifact。下载后用本机私钥解密，并删除这两个临时 Secrets。
4. 保存 `data/p4-agent/config.json`：`host`、`port`、`user`、`hostFingerprints` 来自加密连接信息；`keyPath` 指向专用私钥；`p4Executable`、`p4Port`、`p4User`、`p4Client` 来自本机 P4 配置。限制目录权限为当前 Windows 用户及 SYSTEM。
5. 执行 `powershell -ExecutionPolicy Bypass -File scripts/install-p4-agent.ps1`。代理立即启动，并在当前用户下次登录 Windows 时隐藏启动。重复启动通过本机命名管道防止多实例。

日志位于 `data/p4-agent/agent.log`，达到 1 MB 时轮转。单次检查可运行 `node scripts/p4-sync-agent.js --once`，但应先停止后台实例。日常无需重新部署应用或重新上传 GitHub Secrets。

停用：删除当前用户启动目录下的 `GngCalendarP4Sync.vbs` 并终止该项目的 `p4-sync-agent.js` 进程。永久撤销还需管理员删除服务器 `authorized_keys` 中以 `gng-p4-sync-agent` 结尾的行和 `data/p4-sync/agent-token`。现有活动数据仍可读取。

数据回退：管理员停止同步代理，将 `data/p4-sync/active.json` 指回保留的版本目录（按该目录 `manifest.json` 核对修订号），然后等待服务器下一次读取。不要修改保留版本中的单个文件。
