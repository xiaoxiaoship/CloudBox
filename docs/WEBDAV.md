# CloudBox WebDAV

WebDAV 与用户 Web 同端口、同源，路径前缀：

```text
https://<host>/webdav/
```

## HTTP 与 HTTPS

WebDAV 与用户 Web 共用同一个 Express 应用，因此服务端设置 `server.httpsEnabled` 为 `true` 或 `false` 都能工作；实际地址由当前协议、端口和 WebDAV 地址模式共同决定。

- `webdav.addressMode = auto`：跟随当前请求的协议和 Host 生成地址；浏览器用 HTTPS 打开设置页时得到 `https://.../webdav/`，HTTP 打开时得到 `http://.../webdav/`
- `webdav.addressMode = public`：使用独立配置的 `webdav.base_url`；该地址的协议必须与服务端实际对外协议一致
- 当前远端使用 HTTPS（`server.httpsEnabled = true`，端口 `8686`），因此推荐地址为 `https://<host>:8686/webdav/`

### HTTPS

- 推荐使用，WebDAV 令牌不会以明文传输
- 如果使用 CloudBox 自签证书，客户端必须信任根证书，或在 Rclone/CloudDrive2 中按需配置跳过证书校验
- 使用域名时，证书需要覆盖该域名

### HTTP

- 服务端可以处理 WebDAV 请求，但 HTTP Basic Auth 的令牌只是 Base64 编码，等同于明文传输，**只建议在可信局域网临时使用**
- Windows WebClient 默认通常只允许 HTTPS 下使用 Basic Auth。如果必须用 HTTP 映射，需要在管理员 PowerShell 中设置：

```powershell
reg add HKLM\SYSTEM\CurrentControlSet\Services\WebClient\Parameters /v BasicAuthLevel /t REG_DWORD /d 2 /f
net stop WebClient
net start WebClient
```

- Rclone、CloudDrive2 通常不受 Windows WebClient 的 `BasicAuthLevel` 限制

切换服务端 HTTP/HTTPS 后，应重新生成/复制设置面板中的 WebDAV 地址，并断开旧映射后重新挂载，避免客户端缓存旧协议或旧端口。

## 启用方式

1. 管理员在“功能控制”打开“WebDAV 访问”（`allow_user_webdav`，默认关闭）。
2. 用户在“用户设置 → WebDAV 访问”中点击“启用 WebDAV”，生成独立令牌。
3. 客户端使用**登录用户名 + WebDAV 专用令牌**进行 HTTP Basic Auth，不使用登录密码、Cookie 或 CSRF。

WebDAV 地址有独立的 `webdav.addressMode` / `webdav.base_url` 设置，在管理端“功能控制 → WebDAV 访问”中可像访客模式一样切换“自动 / 强制公网”，通过现有 `HostingService.absoluteUrl()` 生成。

## 支持的方法

- `OPTIONS`：DAV: 1、Allow、MS-Author-Via
- `PROPFIND`：Depth 0/1，返回 DAV:multistatus XML
- `GET` / `HEAD`：下载，支持单段 Range
- `PUT`：流式上传/覆盖，遵守单文件上限、总配额；临时文件 + 原子提交
- `MKCOL`：新建目录
- `DELETE`：删除文件/目录
- `MOVE` / `COPY`：支持 `Destination`、`Overwrite: T/F`
- `LOCK` / `UNLOCK`：返回 `501 Not Implemented`（当前不实现锁定）

`Depth: infinity` 不支持，返回 `403`。

## 路径与安全

- 只接受 `/webdav/` 下的相对虚拟路径，映射到当前认证用户的 `storage_key` 根目录
- 复用 `FileService`、`normalizeRelativePath`、`resolveUserPath`、safePath、配额、审计和事件
- 拒绝 `..`、百分号编码穿越、盘符、绝对路径、UNC、符号链接/Junction 逃逸
- 请求路径和写操作失败记录审计；认证失败记录 `webdav.auth` denied
- 请求经过现有 WAF/IPS；IP 封禁和 `limiters.api` 限流同样适用
- 多用户相互隔离，不能通过路径或参数访问别人的 `storage_key`

## 令牌管理接口

```text
GET    /api/webdav/status
POST   /api/webdav/enable
POST   /api/webdav/disable
POST   /api/webdav/token
DELETE /api/webdav
```

这些管理接口需要普通用户 Session + CSRF；WebDAV 数据接口使用 Basic Auth。

禁用后合法令牌请求返回 `403`；未启用或错误令牌返回 `401`；删除令牌后原令牌失效。

令牌有效期由底层安全设置 `webdavTokenTtlHours` 控制（默认与访客链接相同，24 小时；范围 0～168 小时，0 表示不限）。修改后新生成/重置的令牌按新时长计算；将有效期设为 0 时令牌长期有效，直到用户禁用、删除或管理员重置。过期令牌返回 401，用户需要在设置中重新启用/重置。

## 客户端示例

Windows 资源管理器 / 命令行：

```text
net use Z: https://<host>/webdav/ /user:<用户名> <WebDAV令牌>
```

Rclone（`rclone obscure <令牌>` 后填写 `pass`）：

```ini
[cloudbox]
type = webdav
url = https://<host>/webdav/
vendor = other
user = <用户名>
pass = <obscured-token>
```

macOS Finder、CloudDrive2 等可选择 WebDAV，地址填 WebDAV URL，用户名填 CloudBox 用户名，密码填 WebDAV 令牌。

> Windows WebClient 默认有约 50 MB 单文件限制和约 30 分钟上传超时。大文件建议使用 Rclone 或 CloudDrive2，并尽量使用 HTTPS。

## 存储

WebDAV 启用状态和专用令牌保存在：

```text
C:\ProgramData\CloudBox\storage\.webdav-tokens.json
```

该文件不写核心数据库，不写 `.tasks.json`。

## 流量统计

WebDAV 与用户 Web 共用流量计数中间件：

- GET/HEAD 下载、PROPFIND 等响应正文计入 `uploadedBytes`（服务器 → 客户端）
- PUT 上传请求正文计入 `downloadedBytes`（客户端 → 服务器）
- 实时流量与每日流量都会计入 WebDAV 的 HTTP 请求/响应正文字节
- 每日流量按请求 `req.ip` 区分内网/公网；WebDAV 请求来自内网客户端时计入内网网段
- 统计是应用层 HTTP 正文字节，不含请求头、TCP/TLS 开销或 WebClient 本地缓存
