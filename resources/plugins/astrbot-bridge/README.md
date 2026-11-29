# CloudBox AstrBot Bridge

CloudBox 与 AstrBot（QQ 机器人）联动插件。

## 安全边界

- 本插件**不能**修改 WAF、IPS、安全模式、封禁/解封或安全计数。
- 仅通过宿主只读能力 `ctx.security.getBannedList()` 读取当前封禁列表。
- 所有 HTTP 路由必须携带 `X-Auth-Token`。
- 设置修改经过宿主白名单，仅允许非安全项；非法 key 会被宿主拒绝。
- Token 不得使用默认占位值，长度至少 16 字符。

## 下载

可从 CloudBox v1.0.3 Release 下载：

```text
https://github.com/xiaoxiaoship/CloudBox/releases/download/v1.0.3/astrbot-bridge-1.0.0.zip
```

## 安装

1. 将本目录放入 CloudBox 插件目录（或通过管理端导入 ZIP）。
2. 启用插件。
3. 修改插件私有配置 `plugins/.storage/astrbot-bridge/config.json`：

```json
{
  "authToken": "替换为至少16字符的随机Token",
  "webhookUrl": "http://AstrBot地址:端口/webhook/cloudbox"
}
```

也可以修改 `manifest.json` 中 `config.authToken.default` 和 `config.webhookUrl.default` 作为默认值；`config.json` 优先。

修改配置后重启插件。

## API

基础地址：

```text
http://CloudBox地址:8686/api/plugins/astrbot-bridge
```

所有请求必须带：

```http
X-Auth-Token: <你的 authToken>
```

### 状态

```http
GET /status
```

返回：

```json
{
  "ok": true,
  "service": "cloudbox",
  "stats": {
    "cpu": [],
    "memory": {},
    "onlineUsers": 0,
    "uptimeSeconds": 0,
    "platform": "win32"
  }
}
```

### 封禁列表（只读）

```http
GET /bans
```

返回：

```json
{
  "ok": true,
  "bans": [
    { "id": 1, "scope": "ip", "target": "1.2.3.4", "feature": "loginFailure" }
  ]
}
```

### FRP 状态与控制

```http
GET /frp
X-Auth-Token: <authToken>
```

```http
POST /frp
Content-Type: application/json
X-Auth-Token: <authToken>

{"action":"start"}
```

`action` 仅允许：

```text
start
stop
restart
```

返回 `frp.available`、`frp.running`、`frp.pid` 和错误信息。

### 修改常规设置

```http
POST /settings
Content-Type: application/json
X-Auth-Token: <authToken>

{"key":"allow_public_registration","value":true}
```

允许的 key：

```text
allow_public_registration
user.defaultQuotaBytes（别名 defaultQuotaBytes）
allow_user_preview_image
allow_user_preview_video
allow_user_preview_pdf
allow_user_preview_office
allow_user_extract
allow_user_scan
allow_user_compress
allow_user_direct_share
allow_user_archive_preview
allow_guest_mode
```

以下类型不属于常规设置，宿主会直接拒绝：

```text
security.*、WAF/IPS、封禁/解封、安全计数、管理员账户
```

## Webhook 推送

配置 `webhookUrl` 后，插件监听：

- `user.registered`
- `security.banned`

并向 AstrBot 发送：

```http
POST <webhookUrl>
Content-Type: application/json
X-Auth-Token: <authToken>
```

```json
{
  "event": "security.banned",
  "sentAt": "2026-11-29T02:00:00.000Z",
  "payload": {}
}
```

AstrBot 端可选校验 `X-Auth-Token`。无 Webhook 配置时不会发送。

## 错误码

| HTTP | code | 含义 |
|---|---|---|
| 401 | `UNAUTHORIZED` | Token 缺失或错误 |
| 503 | `BRIDGE_NOT_CONFIGURED` | Token 未配置或仍为默认值 |
| 400 | `SETTING_REJECTED` | 设置 key 不在白名单或类型错误 |
| 404 | `PLUGIN_ROUTE_NOT_FOUND` | 路径错误 |

## 开发验证

```bash
node --check resources/plugins/astrbot-bridge/index.js
```

本插件不访问宿主机文件系统、不直接访问数据库，只使用插件宿主白名单能力。
