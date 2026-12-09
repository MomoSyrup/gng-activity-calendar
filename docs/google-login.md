# Google 登录证书更新

登录流程仍由 `google-auth-library` 验证 Google 签名、签发方、客户端 ID 和凭证有效期，然后检查企业邮箱及已验证邮箱标记。用户的 Google 凭证只提交给应用服务器。

2026-12-09 排查确认：线上主机访问 Google 证书接口和 OpenID 配置接口均超时，强制 IPv4 也失败，且未配置代理。因此增加独立的官方公钥证书更新通道。

`Refresh Google Login Certificates` GitHub Actions 工作流每小时第 17、47 分钟从 `https://www.googleapis.com/oauth2/v1/certs` 通过正常 HTTPS 证书验证下载公开证书，再用现有部署 SSH 权限原子安装到服务器 `data/auth/google-signing-certificates.json`。每次部署也会更新。无需重启应用，不依赖 Windows P4 代理。

缓存严格遵守 Google `Cache-Control: max-age` 和 `Age`，最长不超过 24 小时，也不能超出 X.509 证书自身有效期。未过期的缓存可以在服务器 Google 网络故障期间继续验签；缓存缺失或过期时尝试直接下载，最长等待 5 秒，失败返回 HTTP 503。不会接受过期证书，也不会跳过签名检查。

`/healthz` 中的 `googleLogin.certificates.available` 和 `expiresAt` 可用于检查状态。更新工作流会验证在线进程已读到有效证书，并确认错误签名被拒绝、没有签发会话。此检查不模拟真实员工登录。

如果再次收到“登录验证服务暂时不可用”，先检查证书工作流最近的结果，必要时手动运行 `Refresh Google Login Certificates`。GitHub 定时任务可能延迟，公开仓库长期没有活动也可能自动停用定时任务；若需要严格持续可用，应为服务器配置稳定、受控的 Google HTTPS 出口。源站恢复可达时，应用仍可直接获取证书。

本地证书测试使用 OpenSSL 临时生成隔离的测试证书，不使用员工凭证。Linux CI 已自带 OpenSSL；Windows 测试使用 Git for Windows 附带的 OpenSSL。
