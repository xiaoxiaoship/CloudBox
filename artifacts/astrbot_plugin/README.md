# CloudBox AstrBot 对接插件

这是运行在 AstrBot 一侧的 Python 插件，通过 CloudBox 的 `astrbot-bridge` 插件查询网盘状态、封禁列表并修改白名单常规设置。

## 文件

```text
astrbot_plugin_cloudbox.py   # 主插件
_conf_schema.json            # AstrBot 配置项声明
README.md
```

## 下载

可从 CloudBox v1.0.3 Release 下载可直接导入的 ZIP：

```text
https://github.com/xiaoxiaoship/CloudBox/releases/download/v1.0.3/astrbot_plugin_cloudbox-1.0.0.zip
```

## 安装

1. 将 `astrbot_plugin_cloudbox.py` 和 `_conf_schema.json` 复制到：

```text
AstrBot/data/plugins/astrbot_plugin_cloudbox/
```

2. 重启 AstrBot，或在 AstrBot 插件管理页重新加载。
3. 在 AstrBot 插件配置中填写：

```json
{
  "cloudbox_url": "http://192.168.3.178:8686",
  "auth_token": "与 CloudBox 端一致的Token",
  "timeout_seconds": 10,
  "verify_ssl": false,
  "ca_cert": ""
}
```

`cloudbox_url` 只填 CloudBox 根地址，不要带 `/api/plugins/...`。

局域网使用私有 CA/自签名证书时，默认 `verify_ssl=false`。如果已把 CloudBox 的 `rootCA.pem` 复制到本机，可设置 `verify_ssl=true` 并把 `ca_cert` 指向该文件，以获得完整证书校验。

## CloudBox 端准备

CloudBox 必须启用 `astrbot-bridge` 插件，并在插件配置中设置相同的 `authToken`。CloudBox 端接口：

```text
/api/plugins/astrbot-bridge/status
/api/plugins/astrbot-bridge/bans
/api/plugins/astrbot-bridge/settings
```

所有请求携带：

```http
X-Auth-Token: <auth_token>
```

## QQ 指令

### 查询状态

```text
/cb_status
```

返回在线用户、运行时间、平台、内存占用。

### 查询封禁

```text
/cb_bans
```

返回当前封禁的 IP/账户列表，最多显示 20 条。

### FRP 控制

```text
/cb_frp status
/cb_frp start
/cb_frp stop
/cb_frp restart
```

对应 CloudBox 端接口：

```text
GET  /api/plugins/astrbot-bridge/frp
POST /api/plugins/astrbot-bridge/frp
```

只允许 `start`、`stop`、`restart`，仍要求 `X-Auth-Token`。

### 修改设置

```text
/cb_set <key> <value>
```

例如：

```text
/cb_set allow_public_registration true
/cb_set user.defaultQuotaBytes 5368709120
```

允许的 key 由 CloudBox 宿主白名单控制，包括：

```text
allow_public_registration
user.defaultQuotaBytes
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

`security.*`、WAF/IPS、封禁/解封、安全计数等会被 CloudBox 拒绝，AstrBot 端不会获得这些能力。

## AI 直接调用（LLM Tools）

除 QQ 指令外，插件还向 AstrBot 注册了 4 个 LLM 工具，AstrBot 的 AI 可以在自然语言对话中直接调用：

```text
cloudbox_status   查询云盘状态
cloudbox_bans     查询封禁列表（只读）
cloudbox_set      修改白名单常规设置
cloudbox_frp      查看/启动/停止/重启 FRP
```

例如可以对 AstrBot 说：

```text
看一下 CloudBox 现在在线多少人
把 CloudBox 的 frp 停掉
把公开注册打开
```

这些工具仍然使用同一个 CloudBox 端点和 X-Auth-Token，安全边界与指令模式一致。

## 异常提示

- 网盘未启动/地址错误：提示无法连接 CloudBox。
- Token 错误：提示鉴权失败。
- CloudBox 端未配置 Token：提示桥接插件尚未配置。
- 设置 key 不在白名单：显示 CloudBox 返回的拒绝原因。

## 测试

未安装 AstrBot 时至少可以检查 Python 语法：

```bash
python -m py_compile astrbot_plugin_cloudbox.py
```

真实 AstrBot 环境中需要安装其依赖；本文件不包含 AstrBot 本体。
