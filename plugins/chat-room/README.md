# chat-room

CloudBox 轻量公共群聊插件。

## 功能

- 全站共用一个聊天室，最多保留 200 条消息
- 消息持久化到插件私有 storage 的 `messages.json`，重启插件/CloudBox 后自动恢复最后 200 条
- 启动时会校验并清洗记录；写入采用临时文件 + 原子 rename，避免写到一半损坏
- 不写核心数据库，也不写 `.tasks.json`
- 用户端通过 `ctx.ui.registerComponent` 注入“聊天室”悬浮按钮，点击打开 sandbox iframe
- 每 2 秒单飞轮询 `/messages?since=...`，自动滚到底部
- 消息使用 DOM `textContent` 渲染，从不使用 `innerHTML`
- 支持从自己的网盘选择文件分享到聊天室（`分享文件`）；文件卡片只暴露名称和大小，不暴露源路径
- 其他用户（包括自己）可点击“复制到我的网盘”，在目录选择器里选择自己的目标目录，由主程序复制一份
- 聊天室“分享文件”使用文件夹图标按钮，“复制到我的网盘”使用下载图标按钮（均保留悬停提示和无障碍名称）
- 复制保留目标用户原有配额、单文件大小限制和病毒扫描阻断，不会绕过配额；重名文件返回冲突而不会覆盖
- 管理员在插件管理页的配置弹窗中设置 `maxAttachmentBytes`（单个聊天附件上限，默认 100 MiB）

## 接口

挂载在 `/api/plugins/chat-room/*`：

### `POST /send`

```json
{ "text": "hello" }
```

发送者身份只由后端读取：普通路由使用当前登录会话；Web 插件 iframe 通过短期 UI token（`x-auth-token`）解析当前用户。请求体中的 `username`、`userId`、`sender` 都会被忽略。

成功返回：

```json
{ "id": 1, "userId": 1, "username": "alice", "text": "hello", "time": 1797520000000 }
```

分享网盘文件时：

```json
{ "text": "", "filePath": "documents/report.pdf" }
```

文件路径必须位于发送者自己的网盘内；成功消息会带 `file: { name, size }`（不返回内部路径），文本可以为空。文件大小超过管理员上限返回 413 `FILE_TOO_LARGE`。

### `GET /messages?since=timestamp`

- 不传 `since` 或传 0：返回最近最多 200 条
- 传 `since`：只返回 `time > since` 的增量消息
- 返回 JSON 数组，字段为 `id, userId, username, text, time`

### `GET /me`

返回当前 token/session 对应用户的 `{ id, username }`；未登录返回 401。

### `GET /config`

返回 `{ maxAttachmentBytes }`，供 UI 显示大小上限；未登录返回 401。

### `GET /files?path=<网盘目录>`

列出当前用户自己网盘下的目录和文件，用于文件/目录选择器。只返回 `name, path, type, size, modifiedAt`，无法列出他人的目录。

### `POST /copy`

```json
{ "messageId": 1, "targetDir": "received" }
```

把消息里引用的源文件复制到当前用户选定的自己网盘目录。源用户由消息的服务端记录决定；成功后返回 `{ entry, copiedBytes }`，其中 `entry.path` 是目标文件路径。重名返回 409 `FILE_EXISTS`，超过附件上限或可用配额返回 413（`FILE_TOO_LARGE` / `QUOTA_EXCEEDED`）。实际复制使用主程序的原子上传/配额流程。

## 管理配置

manifest 的 `config` 向插件管理页声明配置项：

```json
{
  "maxAttachmentBytes": {
    "type": "number",
    "default": 104857600,
    "label": "聊天文件大小上限（字节）",
    "description": "单个聊天附件允许的最大字节数，默认 104857600（100 MiB）。"
  }
}
```

管理员在插件管理页点击齿轮，在配置弹窗里修改并保存后，插件自动重新加载。

## 限流与校验

- 每个 IP 每分钟最多成功发送 30 条；超过返回 429 和 `retry-after`
- 文本必须是字符串，1～500 个字符
- 拒绝空消息、纯空白、C0 控制字符和超长消息
- 所有内容按纯文本保存/显示；`<script>` 等标记只作为普通字符显示，不执行
- 请求仍经过 CloudBox 的 WAF/IPS 中间件；高级安全模式下攻击特征可能先被 WAF 拦截

## 权限

manifest 没有申请宿主特权 Scope：

```json
{ "tokenAuth": true, "scopes": [] }
```

`tokenAuth` 仅用于让 sandbox iframe 用 `ctx.ui` 注入的短期 token 调用自己的 `/api/plugins/chat-room/*` 路由；插件通过宿主接口 `ctx.ui.resolveToken(token)` 解析用户，不信任前端发来的用户信息。

## 启用

管理员在插件管理中启用后，用户 Web 侧边栏出现“聊天室”按钮。禁用后：

- `GET /api/plugins/slots` 不再返回入口
- `/api/plugins/chat-room/*` 返回 404 `PLUGIN_NOT_RUNNING`
- 消息保留在插件私有 storage 中，重新启用后恢复；禁用本身不会清空历史消息

存储位置：

```text
plugins/.storage/chat-room/messages.json
```
