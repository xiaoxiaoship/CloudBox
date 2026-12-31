# CloudBox v1.1.1 发布说明

> 发布日期：2026-12-31  
> 程序版本：1.1.1  
> 随附插件：`ssh-gateway` 1.0.0

## 新增：ssh-gateway 插件

- 管理员预置 SSH 目标：名称、host、port、用户名、密码或私钥（可带口令）、标签、描述、启用状态。
- 所有已登录网盘用户默认可使用已启用目标，无需逐用户授权；普通用户看不到 host、port、用户名、凭据和主机指纹。
- Web 交互终端使用本地打包的 xterm.js，支持实时输入输出、窗口 resize、断开、连接状态、空闲超时、最大会话时长、深色/浅色跟随和移动端布局。
- 新增独立外部 API：
  - `POST /api/plugins/ssh-gateway/connect`：仅接受 `configId`，返回一次性 WebSocket ticket。
  - `POST /api/plugins/ssh-gateway/exec`：接收 `configId`、`command` 和可选 `timeoutMs`，返回 `stdout`、`stderr`、`exitCode` 等信息。
  - `GET /api/plugins/ssh-gateway/status`：返回安全状态摘要。
  - 外部调用使用独立 `Authorization: Bearer` API Token，不复用登录 Session。
- API Token 支持目标范围、`connect` / `exec` 权限、独立限流、并发上限、有效期和即时撤销；服务端只保存 Token 哈希。
- 凭据通过宿主 SecretBox 加密，前端、日志和审计不包含密码、私钥、口令或 Token 明文。
- 主机边界：拒绝回环、链路本地、未指定地址、CloudBox 本机全部网卡地址和受保护主机清单；主机名解析后校验全部结果并固定目标 IP。
- SSH 主机密钥采用 TOFU：首次握手记录指纹，后续不匹配拒绝；管理端可查看、固定或重置。
- `/exec` 默认仅允许目标预置的精确命令白名单，可逐目标切换“允许任意命令”；Web 交互终端始终是完整 shell。
- 目标、Token、全局/目标/Token 并发、`/exec` 超时、输出上限、空闲超时、最大会话时长均可配置，停止、超时、撤销和断开都释放槽位。
- 连接开始/结束、退出码、错误原因、目标、用户或 Token 身份、IP、主机指纹事件写入宿主审计。

### 通用插件安全桥

- 插件子进程新增 `ctx.secrets.encrypt/decrypt`、`ctx.audit.record/list`、`ctx.registerWebSocket`，`activate` 可返回清理函数。
- 新增通用 WebSocket 升级桥、管理员插件 API 代理、Electron IPC 管理页桥，以及外部路由的 `Authorization: Bearer` 转发。
- 新增通用 manifest 开关 `webUiRequiresEnabled`，声明该开关的插件禁用后关闭 Web 入口；不声明该开关的既有插件保持原行为。

## 安全与扫描

- 安全查杀支持对文件夹递归扫描并逐文件记录结果。
- 本地 ClamAV 优先执行单次目录扫描，解析逐文件结果；不支持目录扫描时回退到逐文件扫描。
- 风险子文件继续被下载、分享和解压拦截；文件夹复制、移动、改名时查杀记录随路径迁移，删除时清理子路径记录。
- “底层安全控制”新增“文件夹查杀最大文件数”，默认 5000，超过上限拒绝发起。
- 跳过扫描的文件保持“跳过”，不会标记为安全。

## 硬件告警与资源监控

- 新增硬件资源告警：CPU、内存或磁盘活动按最近 60 秒平均占用判断，持续达到阈值后通过“本地资源告警”事件发送邮件。
- 邮件附带主机名、操作系统、CPU 型号/核心数、物理内存总量、当前占用、阈值和持续时间。
- “底层安全控制”新增硬件告警阈值与持续时间设置；同一连续过载只告警一次，回落后重新计数。
- 管理端 CPU 卡片在占用百分比左侧显示操作系统报告的 CPU 频率，与 CPU 使用率共用每秒采样和 1 分钟内存历史。

## 界面与账户安全模式

- 用户 Web 标签页标题改为 `CloudBox`，访客页标题为 `CloudBox访客访问`。
- 登录页和用户页移除“文件保存在本机”等页脚补充文案。
- 用户 Web、访客页、管理端登录/初始化页和加载页的内部 CloudBox 云形图标统一为标签页 favicon 的路径；背景和主题取色逻辑保持不变。
- 桌面应用与托盘图标替换为黑底白云图标。
- 管理端最小页面宽度由 1320px 调整为 960px，默认 1180px 窗口不再出现页面级横向滚动。
- 账户安全模式开启后，页眉徽标显示“受限访问”。
- 安全模式下用户设置仍列出管理员已启用的全部功能（访客、WebDAV、直链分享、AI 助手、站点托管），但功能入口、用户名保存和头像修改全部禁用。
- 访客页复用用户 Web 个性化配置，消除首屏加载延迟，显示文件夹大小，并使用与用户 Web 一致的只读徽标。

## 下载与校验

| 文件 | 说明 |
|---|---|
| `CloudBox-Setup-1.1.1-x64.exe` | Electron 桌面安装包 |
| `CloudBox-Portable-1.1.1-x64.exe` | Electron 桌面便携版 |
| `CloudBox-Server-1.1.1-x64.exe` | Windows Server 服务安装包 |
| `CloudBox-Server-Portable-1.1.1-x64.zip` | Windows Server 便携包 |
| `ssh-gateway-1.0.0.zip` | SSH 网关插件运行包 |
| `CloudBox-1.1.1-docs.zip` | 文档包 |
| `SHA256SUMS-v1.1.1.txt` | 发布资产校验值 |

升级前请备份数据目录；安装包默认保留用户数据。Server 用户也可使用 `CloudBox-Server-1.1.1-x64.exe` 升级。插件可从 CloudBox 管理端插件页导入 `ssh-gateway-1.0.0.zip` 后启用。

## 验证

```text
TypeScript typecheck: pass
Web/Admin typecheck: pass
Automated tests: 320 pass / 0 fail
Web/Admin/Headless/Main builds: pass
SSH Gateway Web E2E: pass
Electron E2E: pass
Electron plugin admin E2E: pass
Packaged Electron E2E: pass (0 page errors / 0 console errors)
```

SSH 网关自动化使用本地 `ssh2` 桩服务器模拟密码/私钥、shell、exec、resize、退出码、超时和主机密钥轮换，未连接真实 Hyper-V 虚拟机。

## 已知限制

- WebSocket 升级发生在 Express 之外，不经过宿主 `/api` 的 WAF/IPS 和全局限流；升级使用一次性 ticket、Origin 绑定、插件状态和权限校验，没有逐 IP 的 WebSocket 限流。
- SSH 网关会话、ticket、并发槽位和进行中的命令保存在插件子进程内存中，插件或 CloudBox 重启后丢失。
- `ssh-gateway` 仅支持密码/私钥认证，不含 SFTP、端口转发、X11、agent 或 keyboard-interactive。
- `ssh-gateway` 未调用 `ctx.traffic.report`，SSH/终端流量不会进入 CloudBox 流量统计。
- 管理端 SSH 网关配置页使用固定深色样式；用户 Web 终端同步明暗主题与强调色，不继承自定义窗口底色和背景图。

## 版本

```text
CloudBox: 1.1.1
ssh-gateway: 1.0.0
```
