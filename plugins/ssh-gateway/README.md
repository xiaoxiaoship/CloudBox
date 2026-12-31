# SSH 网关（`ssh-gateway`）

CloudBox 插件：管理员预置 Hyper-V 虚拟机 / Linux / Windows Server 的 SSH 目标；所有已登录网盘用户通过 Web 交互终端使用已启用目标；远端脚本使用独立 API Token 调用 `/exec` 执行受白名单限制的命令。

所有 SSH 业务逻辑都在插件子进程里；CloudBox 核心只新增了通用安全桥（SecretBox 操作、宿主审计、WebSocket 升级转发、管理员插件 API 代理）。插件目录不依赖工作区根目录的 `node_modules`，运行时需要的东西都已打进插件目录。

## 安装与启用

1. 在 CloudBox 管理端打开「插件」。
2. 导入本目录的 ZIP（推荐 `dist/ssh-gateway-1.0.0.zip`，只包含运行文件，不含 `node_modules`、源码和测试）或包含 `manifest.json` 的文件夹。
3. 打开 `ssh-gateway` 的开关。首次启用后，用户 Web 右侧会出现「SSH 网关」入口，管理端插件卡片会出现配置按钮。

运行文件：

| 文件/目录 | 用途 |
| --- | --- |
| `manifest.json` | 名称 `ssh-gateway`、`tokenAuth: true`、`webUiRequiresEnabled: true` |
| `index.js` → `server.bundle.cjs` | 打包后的服务端（含 `ssh2` 纯 JS 实现，无原生加速依赖） |
| `web-ui/` | 用户 Web 终端：xterm.js、FitAddon、样式与字体均为本地资源，无 CDN |
| `admin-ui/` | 管理员配置页（目标 / Token / 设置 / 审计） |
| `package.json`、`scripts/pack.mjs` | 仅构建用；运行时不需要安装依赖 |

插件 ZIP 低于 CloudBox 的 20 MB / 2000 条目限制，解压后远低于 64 MB。

## 管理端配置

入口：CloudBox 管理端 →「插件」→ 启用 `ssh-gateway` → 点击插件的配置按钮。Electron 与 Web 管理版使用同一份 `admin-ui`，通过宿主提供的管理员鉴权桥调用插件 API；iframe 内没有管理员 Cookie，也不会把管理员凭据放进 URL。

Web 管理版的 iframe 静态页面由公开路径 `/plugin-admin-ui/ssh-gateway/index.html` 提供（只含不含数据的 UI 文件，CSP 仅允许管理端源嵌入）；所有目标/Token/设置/审计数据仍经 `/api/admin/plugins/ssh-gateway/proxy/admin/*` 的管理员会话 + CSRF 代理读取。

### 目标

新增/编辑目标时可设置：

- 名称、host、port、用户名
- 认证方式：密码，或 OpenSSH/PEM 私钥（可选私钥口令）
- 标签、描述、启用状态
- `/exec` 白名单命令、是否允许任意 `/exec` 命令、目标最大并发

凭据由宿主 SecretBox 加密后存入插件私有目录的 `targets.json`，文件里只有 `enc:v1:` 密文，前端 API 只返回 `passwordSet` / `privateKeySet` / `passphraseSet`。编辑目标时密码、私钥、口令留空会保留原密文；新输入的内容会在服务端校验后替换。私钥解析失败只返回安全的错误码，不回显输入。

Host 校验在保存目标和每次建立连接时都会执行：

- 始终拒绝回环（`127.0.0.0/8`、`::1`、IPv4-mapped）、链路本地（`169.254.0.0/16`、`fe80::/10`）、未指定地址（`0.0.0.0`、`::`、`0.0.0.0/8`）以及 CloudBox 本机所有网卡地址。
- 不封禁全部 RFC1918：Hyper-V 虚拟机通常在局域网内。
- 管理端「受保护主机 / IP / CIDR」清单可额外保护 Hyper-V 宿主管理地址；支持 IPv4/IPv6 CIDR 和主机名。
- 主机名解析后校验**所有** A/AAAA 结果；校验通过后 SSH 客户端连接被固定的那个 IP，不会再次解析，避免 DNS 重绑定。

### 主机密钥（TOFU）

- 首次建立 SSH 握手时记录服务器公钥的 `SHA256:` 指纹和算法，审计动作 `hostkey.firstTrust`。
- 之后每次连接必须与已记录指纹一致；不一致拒绝并审计 `hostkey.mismatch`。仅在你确认服务器重装或轮换密钥后，才在目标编辑页重置指纹。
- 管理端可查看指纹、点击「固定当前指纹」记录管理员确认，或「重置」后重新按 TOFU 记录。
- 修改目标 host/port 会清空该目标的旧指纹。

### API Token

管理端「API Token」页生成、查看、撤销：

- 名称、允许的 `configId` 列表、`connect` / `exec` 权限
- 独立请求限流（上限 + 窗口秒数）、最大并发、可选有效期
- 限流以固定窗口统计 `/exec` 与 `/connect` 调用；`/status` 与 `/targets` 只读摘要不消耗 Token 限流额度。
- 明文只在创建成功后显示一次；`tokens.json` 只保存 SHA-256 哈希和元数据，列表接口不回传明文或哈希。
- 撤销立即生效：关联的 WebSocket 会话和进行中的 `/exec` 会被终止。Token 到期也会拒绝新请求并终止活动会话/命令。
- Token 创建后不可编辑（除撤销）；需要不同权限时创建新 Token 并撤销旧 Token。

### 资源与安全设置

界面以秒展示，服务端按毫秒保存：

| 设置 | 默认值 | 范围 |
| --- | --- | --- |
| Web 终端空闲超时 `idleTimeoutMs` | 600000 ms（10 分钟） | 1000–86400000 |
| Web 最大会话时长 `maxSessionDurationMs` | 3600000 ms（1 小时） | 1000–86400000 |
| `/exec` 默认/最大超时 `execTimeoutMs` | 30000 ms | 100–600000 |
| SSH 连接超时 `connectTimeoutMs` | 10000 ms | 100–120000 |
| 全站最大并发（会话+命令）`maxConcurrent` | 8 | 1–128 |
| 单次 `/exec` stdout/stderr 输出上限 `maxExecOutputBytes` | 1048576 B | 1024–16777216 |
| WebSocket ticket 有效期 `ticketTtlMs` | 30000 ms | 1000–300000 |
| 新 Token 默认限流 `tokenRateLimitMax` / `tokenRateLimitWindowSeconds` | 60 次 / 60 秒 | 1–100000 / 1–86400 |
| 新 Token 默认最大并发 `tokenMaxConcurrent` | 2 | 1–64 |
| 受保护主机清单 `protectedHosts` | `[]` | 最多 200 条 |

目标可设置更小的 `maxConcurrent`（0 表示跟随全局）；Token 可设置更小的限流和并发（受全局/目标上限共同约束）。会话与命令共享全局/目标/Token 并发计数，断开、超时、SSH 错误、Token 撤销或插件停止都会释放槽位。

设置保存时如果新增了受保护清单，已有连接会在下一次安全校验失败时被终止。

## 用户 Web 终端

1. 用户登录 CloudBox Web。
2. 点击右侧悬浮的「SSH 网关」。
3. 从下拉框选择一个已启用目标，点击「连接」。连接成功后可在 xterm.js 中操作完整 shell，包括移动端键盘；「断开」主动结束会话。

实现要点：

- `web-ui/index.html` 引入本地 `xterm.css`、`app.css`、`xterm.css` 和打包后的 `app.js`（含 `@xterm/xterm`、`@xterm/addon-fit`）；没有 CDN 或远程字体。
- 前端继承 CloudBox 的 slot token + `X-Auth-Token` 身份模型，不使用同源 Cookie；连接前先调用 `POST /api/plugins/ssh-gateway/connect` 换取一次性、短有效期 ticket，WebSocket URL 只带 ticket，不带 CloudBox Session Token 或 slot token。
- 支持深色/浅色主题，跟随 `cloudbox:init` / `cloudbox:appearance` 的外观消息（`appearance.theme` 与 accent 色）。
- 输入、输出、resize 走 JSON WebSocket 消息；空闲超时、最大会话时长、Token 过期、撤销、目标禁用、插件停止都会终止会话。
- 普通用户只能拿到启用目标的安全字段（`id/name/tags/description/enabled/status`），看不到 host、port、用户名、凭据或主机指纹。

用户 Web 页面的 WebSocket 只能由：

- 通过 CloudBox 登录会话（或 `X-Auth-Token` 解析出的有效用户）签发的 ticket；
- 或拥有 `connect` 权限且允许该 `configId` 的 API Token 签发的 ticket

来建立。slot iframe 的 ticket 类型绑定为仅允许 `Origin: null`；同源用户 ticket 必须匹配签发时的 CloudBox Web Origin；Token ticket 允许非浏览器客户端不带 Origin，但带 Origin 时必须匹配。Origin 错误不消耗 ticket，真正使用后立即失效。

## 对外 SSH 网关 API

挂载前缀：`/api/plugins/ssh-gateway`。完整路径以实际 CloudBox 地址为准。

### 身份

- 用户会话（Cookie）或 slot token（`X-Auth-Token`）：用于 `/targets`、`/connect`、`/status`。
- API Token（`Authorization: Bearer cbssh_...`）：用于 `/exec`（必须）、`/connect`、`/status`（以及过滤后的 `/targets`）。`/exec` 不接受 CloudBox 登录 Session，也不接受 slot token。

### `GET /targets`

返回启用目标的安全字段；API Token 只看到其 `configIds` 中的目标。无 host/port/username/凭据。

### `POST /connect`

用户/slot/Bearer 均可（Bearer 需要 `connect` 权限）。请求体严格只允许 `configId`：

```json
{ "configId": "tgt_..." }
```

返回一次性 ticket，而不是把用户会话交给 WebSocket：

```json
{
  "ok": true,
  "ticket": "…一次性随机值…",
  "expiresAt": 1760000000000,
  "wsPath": "/api/plugins/ssh-gateway/ws",
  "target": { "id": "tgt_...", "name": "MC VM" }
}
```

禁止在 `/connect`、`/exec` 或 WebSocket 里传入任意 `host`、`port`、`username`、密码、私钥等连接参数；额外字段返回 `400 UNKNOWN_FIELDS`（未知字段）或对应字段校验错误。

### `POST /exec`

仅 Bearer Token（需要 `exec` 权限且目标在 `configIds` 中）：

```bash
curl -X POST "https://cloudbox.example/api/plugins/ssh-gateway/exec" \
  -H "Authorization: Bearer cbssh_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" \
  -H "Content-Type: application/json" \
  -d '{"configId":"tgt_xxx","command":"systemctl status minecraft","timeoutMs":5000}'
```

请求体只允许 `configId`、`command`、可选 `timeoutMs`（10 到 `execTimeoutMs`）。成功响应包含 `stdout`、`stderr`、`exitCode`、`signal`、`truncated`、`stdoutTruncated`、`stderrTruncated`、`durationMs`、`operationId`、`target`。命令非零退出仍然是 HTTP 200，`exitCode` 保留真实退出码；传输错误/超时才是 HTTP 错误。

命令白名单：

- 目标 `allowAnyExec=false` 时，`command` 必须与 `execWhitelist` 中某一条**完全相等**（不做前缀匹配、不解析 shell、不拼接参数）。`echo allowed; id` 不会匹配 `echo allowed`。
- `allowAnyExec=true` 时跳过白名单，但仍受认证、目标范围、禁用状态、限流、并发和超时约束。
- Web 交互终端不受该白名单限制，始终是完整 shell。

### `GET /status`

用户/slot/Bearer 可读的安全摘要：运行/启用状态、目标总数/启用数、活动会话/命令/并发上限、ticket 数、超时与并发设置。Bearer 响应还包含自身 Token 的配额摘要；不包含目标列表、凭据、哈希或内部路径。

### Token 管理（管理端界面/鉴权桥）

管理端操作经 `/api/admin/plugins/ssh-gateway/proxy/admin/...`（Web）或 Electron 的 `plugins:admin-request` IPC 转发到插件子进程并带管理员断言。普通用户会话直接访问插件的 `/admin/*` 路由会收到 `403 ADMIN_REQUIRED`。管理端可用：

- `GET /admin/overview`
- `GET/POST /admin/targets`、`PUT /admin/targets/:id`、`DELETE /admin/targets/:id`
- `POST /admin/targets/:id/hostkey/pin`、`POST /admin/targets/:id/hostkey/reset`
- `GET/POST /admin/tokens`、`POST /admin/tokens/:id/revoke`
- `GET/PUT /admin/settings`
- `GET /admin/audit?limit=100`

这些路由不是公共 API；由管理 UI 调用，且都要求 `req.admin === true`。

### 错误码

| HTTP | `code` 示例 | 含义 |
| --- | --- | --- |
| 400 | `UNKNOWN_FIELDS` / `INVALID_FIELD` / `HOST_LOOPBACK` / `HOST_LINK_LOCAL` / `HOST_UNSPECIFIED` / `HOST_LOCAL_INTERFACE` / `HOST_PROTECTED` / `INVALID_PRIVATE_KEY` | DTO、白名单配置或主机安全校验失败 |
| 401 | `UNAUTHORIZED` / `API_TOKEN_REQUIRED` / `TOKEN_INVALID` / `TOKEN_REVOKED` / `TOKEN_EXPIRED` / `WS_TICKET_INVALID` / `WS_TICKET_EXPIRED` | 缺少或无效身份/ticket |
| 403 | `TOKEN_PERMISSION_DENIED` / `TARGET_NOT_ALLOWED` / `TARGET_DISABLED` / `COMMAND_NOT_ALLOWED` / `WS_ORIGIN_REJECTED` / `ADMIN_REQUIRED` | 权限、目标状态、白名单或 Origin 拒绝 |
| 404 | `TARGET_NOT_FOUND` | 目标不存在 |
| 409 | `HOST_KEY_MISMATCH` / `NO_HOST_KEY` / `CREDENTIAL_UNAVAILABLE` | 主机密钥或凭据问题 |
| 429 | `RATE_LIMITED`（带 `Retry-After`）/ `CONCURRENCY_LIMIT` | Token 限流或并发上限 |
| 502 | `SSH_CONNECT_FAILED` / `SSH_AUTH_FAILED` / `SSH_EXEC_FAILED` / `SSH_CONNECTION_LOST` / `SSH_SHELL_FAILED` | SSH 连接/命令失败 |
| 504 | `CONNECT_TIMEOUT` / `EXEC_TIMEOUT` | 连接/命令超时 |

所有权限、白名单、限流、并发、超时、主机密钥和失败连接都会写宿主审计（动作 `plugin.ssh-gateway.*`），细节包含用户或 `apiTokenId`/`apiTokenName`、IP、`targetId`/`targetName`、会话/操作 id、退出码和错误码/原因；不写命令原文、终端输入输出、密码、私钥、口令或 Token 明文。

## WebSocket 协议

满足条件后连接：

```text
ws(s)://{cloudbox-host}/api/plugins/ssh-gateway/ws?ticket={one-time-ticket}
```

客户端发送 JSON 文本：

```json
{ "type": "input", "data": "ls\r" }
{ "type": "resize", "cols": 120, "rows": 40 }
{ "type": "ping" }
```

服务端发送：

```json
{ "type": "ready", "sessionId": "sess_...", "target": { "id": "tgt_...", "name": "..." }, "cols": 80, "rows": 24 }
{ "type": "output", "data": "..." }
{ "type": "error", "code": "IDLE_TIMEOUT", "message": "..." }
{ "type": "exit", "exitCode": 0, "signal": null, "errorCode": null, "reason": "remote_exit" }
{ "type": "pong", "time": 1760000000000 }
```

`exit` 后服务端会关闭 WebSocket；`error` 可能伴随关闭。客户端断开由服务端审计为 `client_disconnected`。终端单条输入上限 65536 字符，WebSocket 单帧由宿主限制在 256 KiB。

## 安全边界与已知限制

- 目标连接参数只能由管理员预设；任何 API 调用者都不能指定任意 host/port/username。
- 不提供 SFTP/文件传输、端口转发、X11、agent 转发或键盘交互认证（keyboard-interactive）。认证仅支持 password 与 privateKey（可带口令）。
- 没有逐用户目标授权：按确认的设计，所有启用目标对所有已登录 CloudBox 用户开放；需要限制用户时，请勿把敏感主机配置为启用目标。
- API Token 只能创建和撤销，不能在线修改权限/范围；请在管理端创建新 Token。Token 权限与目标范围在每次请求和升级时检查。
- 会话和 ticket 存在插件子进程内存中；插件重启/CloudBox 重启后会话中止，已签 ticket 失效，客户端需重新连接。资源并发槽位随之释放。
- 修改运行中目标的 host/port 或凭据不会迁移已建立会话；禁用/删除目标或撤销 Token 会主动终止关联会话/命令。
- 管理端受保护清单里的无法解析主机名不会导致全部连接失败；静态 IP/CIDR、CloudBox 本机地址和内置禁止范围仍始终生效。建议使用 IP/CIDR 做关键保护。
- 对 WebSocket 升级，宿主不会经过 Express 的限流/IPS/WAF；插件在升级前做 ticket、Origin、插件状态、限流/并发和用户/Token 有效性检查。
- 管理端 `pin` 固定的是当前已观察到的指纹；不能在从未连接过的情况下预先录入一个未知指纹。若需先建立基线，请先连接一次，核对指纹后再点击固定。

## 构建、打包与测试

插件开发依赖（`ssh2`、`@xterm/xterm`、`@xterm/addon-fit`、`esbuild`）只用于构建；服务端和前端产物已生成并可直接导入。

```powershell
cd plugins/ssh-gateway
npm ci
npm run build
npm run pack
```

`npm run build` 生成：

- `server.bundle.cjs`：esbuild 打包的服务端；`ssh2` 的 `cpu-features` 与原生 `.node` 可选加速模块被显式排除，运行时走纯 JS fallback（Windows/Linux 均可）。
- `web-ui/app.js`、`web-ui/app.css`、`web-ui/xterm.css`：本地 xterm.js 前端。

`npm run pack` 生成 `dist/ssh-gateway-1.0.0.zip`，只含 `manifest.json`、`index.js`、`server.bundle.cjs`、`web-ui/`、`admin-ui/`、`README.md`、`THIRD_PARTY_NOTICES.md`、`package.json`。

自动化测试位于仓库根：

```powershell
node --test --test-force-exit tests/integration/sshGateway.test.ts
node --test --test-force-exit tests/integration/sshGatewayWebSocket.test.ts
npm test
```

测试用 `ssh2.Server` 在 `127.0.0.1` 的临时端口模拟密码/私钥认证、shell、exec、窗口 resize、退出码、超时和主机密钥轮换，不连接真实虚拟机。

测试专用逃生阀：`createTestServer({ pluginEnv: { CLOUDBOX_SSH_GATEWAY_TEST_ALLOW_LOOPBACK: '127.0.0.1:<port>' } })` 只允许精确的 `ip:port` 回环对通过内置回环检查；生产代码不会设置该环境变量，受保护清单仍然生效。不要把此变量用于生产部署。

## 数据与移除

插件私有文件位于 CloudBox 插件存储目录的 `.storage/ssh-gateway/`：`targets.json`（目标与 SecretBox 密文/主机指纹）、`tokens.json`（Token 哈希与元数据）、`settings.json`。卸载插件只移除插件目录和运行时状态，不保留活动会话；如需保留配置请先备份上述文件，否则不要自行复制到不受信任的位置。私钥/密码密文只能由原 CloudBox 数据目录的 SecretBox 密钥解密。

## 第三方组件

详见 `THIRD_PARTY_NOTICES.md`：ssh2（MIT，纯 JS 及 asn1/bcrypt-pbkdf/safer-buffer）、xterm.js 与 FitAddon（MIT）。构建脚本不会把工作区根目录的 Electron、数据库或其他原生模块打进插件。
