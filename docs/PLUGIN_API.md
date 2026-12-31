# CloudBox 插件开发与 API / Plugin Development & API

> 适用版本：1.1.0  
> Applies to: 1.1.0

## 本文目录 / Contents

```text
插件开发与 API
├── 1. 运行模型
├── 2. 目录结构
├── 3. manifest.json
├── 4. index.js 与 ctx
├── 5. HTTP 路由
├── 6. 事件
├── 7. 私有 storage
├── 8. Web 主题与 Web 接管
├── 9. 管理员设置页面
├── 10. 安全边界
├── 11. 示例
├── 12. 插件流量上报
├── 13. 插件读取管理概览数据
├── 14. UI Slot 身份与 tokenAuth
├── 15. Overview metrics for plugins
├── 16. 主题、字体与外观同步
├── 17. 插件可读写的宿主设置
├── 18. 安全桥接：SecretBox、审计、WebSocket 与管理端 API
```

---

## 1. 运行模型

插件运行在**独立子进程**中，主进程通过 IPC 转发请求、事件和日志，不 `require` 插件代码。

```text
CloudBox 主进程
  └── child_process.fork(插件 index.js)
        ├── HTTP 路由请求
        ├── 核心事件
        └── 插件日志
```

插件崩溃不会直接拖垮主进程；禁用插件会发送 shutdown 并结束子进程。

## 2. 目录结构

```text
plugins/
└── my-plugin/
    ├── manifest.json          # 必需
    ├── index.js               # 必需，导出 activate(ctx)
    ├── admin-ui/
    │   └── index.html         # 可选，管理员设置页面
    ├── web-theme.css          # 可选，注入 Web 主题
    └── web-override/
        ├── index.html         # 可选，接管 Web 首页
        └── assets...
```

插件安装目录默认为“系统设置 → 插件目录”。

## 3. manifest.json

```json
{
  "name": "ai-summary",
  "version": "1.0.0",
  "description": "调用外部 AI 生成摘要",
  "author": "CloudBox",
  "previews": [".json"],
  "scopes": ["download.read", "download.write"],
  "adminUrl": "https://example.com/plugin-settings"
}
```

字段：

- `name`：小写字母/数字/短横线，2–64 字符，用作目录名和 URL 的一部分。
- `version`：非空字符串。
- `description` / `author`：可选。
- `previews`：可选，声明自定义预览扩展名。
- `adminUrl`：可选，HTTP/HTTPS 设置页面；配置后插件卡片显示设置齿轮并调用系统浏览器打开。
- 如果存在 `admin-ui/index.html`，也视为有设置页面。

## 4. index.js 与 ctx

```js
module.exports = async function activate(ctx) {
  const router = ctx.createRouter();

  router.post('/generate', async (req) => {
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, input: req.body },
    };
  });

  ctx.registerRouter('', router);

  ctx.on('file.uploaded', (payload) => {
    ctx.logger.info('uploaded', payload.path);
  });
};
```

### ctx 提供

- `ctx.download.list(userId?)`
- `ctx.download.getPeers(taskId)`
- `ctx.download.create(userId, url, targetPath)`
- `ctx.download.pause(taskId)`
- `ctx.download.cancel(taskId)`
- `ctx.file.read(userId, path)` / `file.write` / `file.list` / `file.getUrl`
- `ctx.createRouter()`
- `ctx.registerRouter(prefix, router)`
- `ctx.on(event, handler)`
- `ctx.storage`
- `ctx.logger`
- `ctx.manifest`
- `ctx.file.preparePreview(userId, path)`：申请当前用户网盘文件的安全预览材料，需 `file.preview` Scope
- `ctx.file.inspect(userId, path)`：返回网盘文件的安全元数据 `{ path, name, size, modifiedAt }`，不返回绝对路径；会拒绝目录、越界/符号链接和已判定感染的文件
- `ctx.file.copyShared(input)`：`{ sourceUserId, sourcePath, targetUserId, targetDir, targetName, maxBytes }`，把另一个用户网盘中的单个文件复制到目标用户的选择目录。主程序会校验源文件、目标配额、单文件大小、感染扫描和同名冲突，并使用原子上传流程；返回 `{ entry, copiedBytes }`。无额外 Scope（与现有 `ctx.file.read/list/write` 同一信任模型）
- `ctx.traffic.report(input)`：上报插件自行发出的外部请求/响应字节数，需 `traffic.report` Scope
- `ctx.system.getOverview(input?)`：只读读取管理概览页的实时流量、每日流量、CPU/RAM/磁盘数据
- `ctx.appearance.get()`：读取当前主题色、UI 底色、一级/二级窗口不透明度、渐变对应色、蒙版、字体与深/浅背景元数据；外观变化时触发 `appearance.changed` 事件
- `ctx.appearance.update(input)` / `importAsset(kind, name, bytes)` / `removeAsset(kind)` / `applyPreset()` / `reset()`：修改全局个性化设置与素材，需 `appearance.write` Scope；详见第 16 节
- `ctx.ui.registerComponent(component)`：注册用户 Web 悬浮入口；`ctx.ui.resolveToken(token)` 校验 slot UI token
- `ctx.settings.get(key)` / `ctx.settings.set(key, value)`：仅允许修改宿主白名单中的非安全设置（见第 17 节）
- `ctx.frp.status/start/stop/restart`：控制 FRP 服务
- `ctx.user.getInfo/updateQuota/getMeta/setMeta`：读取用户、配额与插件元数据
- `ctx.ai.registerTool/injectPrompt`：注册 AI 工具与系统提示词
- `ctx.config.get/set`、`ctx.schedule(expression, handler)`、`ctx.logger`、`ctx.storage.dir/read/write`

## 5. HTTP 路由

路由挂载到：

```text
/api/plugins/{name}/{prefix}
```

请求对象：

```ts
{
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  user: { id: number; username: string; role: string } | null;
}
```

返回：

```ts
{
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}
```

示例：

```http
POST /api/plugins/ai-summary/generate
Content-Type: application/json
Cookie: cloudbox_session=...
X-CSRF-Token: ...

{"text":"需要总结的文本"}
```

约束：

- 需要 CloudBox 登录 Session。
- 非 GET/HEAD 请求需要 CSRF Token。
- 插件未启用/未运行返回 404 `PLUGIN_NOT_RUNNING`。
- 插件异常返回 `PLUGIN_ERROR`，不影响主服务。

## 6. 事件

可用事件：

- `file.uploaded`
- `file.deleted`
- `download.started`
- `download.completed`
- `user.registered`
- `user.created`

插件只能订阅，不支持向主进程发送任意事件。

## 7. 私有 storage

每个插件有独立目录：

```text
plugins/.storage/{name}
```

API：

```js
ctx.storage.get('apiKey', '');
ctx.storage.set('apiKey', '...');
ctx.storage.read('data.json');
ctx.storage.write('data.json', '{}');
ctx.storage.dir;
```

插件不能通过 ctx 读取其他插件或用户文件。

## 8. Web 主题与 Web 接管

### 主题

放置 `web-theme.css`，启用后由：

```http
GET /api/public/plugin-theme.css
```

返回所有已启用主题的拼接结果，并注入 Web `<head>`。

### Web 接管

1. 插件包含 `web-override/index.html`。
2. 启用插件。
3. 在插件页打开“允许此插件接管 Web 界面”，确认红色警告。
4. 用户访问 `/` 时，CloudBox 用 sandbox iframe 包装该 HTML；页面不再直接替换主文档。

接管页面只能通过标准 `/api/*` 与后端通信（Session + CSRF），不能访问本地文件系统。CSP 由 CloudBox 设置，资源放在 `web-override/` 并通过 `/plugin-web/{name}/...` 引用。

## 9. 管理员设置页面

两种方式：

1. `admin-ui/index.html`：
   - Electron GUI：通过 `plugin-admin://{name}/index.html` 沙箱 iframe 加载。
   - Web 管理版：通过 `/api/admin/plugins/{name}/admin/index.html` 加载，受管理员 Session 保护。
2. `manifest.adminUrl`：插件卡片右侧设置齿轮，调用系统浏览器打开 HTTP/HTTPS 页面。

选择 `adminUrl` 时，插件需要自行提供可访问的 Web 服务与鉴权。

## 10. 安全边界

- 独立子进程，不是虚拟机级隔离。
- 子进程环境变量仅保留最小集合。
- 插件路由请求经主进程鉴权和 CSRF。
- 插件 storage 由主进程创建，不能访问其他插件/用户文件。
- 导入 ZIP 会校验路径，拒绝 `../` 与绝对路径；ZIP 最大 20MB、最多 2000 条目。
- Web 管理版支持从浏览器上传 ZIP；文件夹导入仍仅 GUI 支持。
- 启用/禁用、Web 接管、卸载都会写审计日志。
- 插件写入全局个性化需要声明并由管理员授予 `appearance.write` Scope；写入复用管理端的校验、素材导入和审计链路，审计动作以 `plugin.personalization.*` 记录并包含插件名。
- 只安装可信插件，尤其是需要 Web 接管的插件。

## 11. 示例

- `resources/plugins/ai-summary`：外部 AI 摘要 + admin-ui。
- `resources/plugins/dark-neon-theme`：CSS 主题注入。
- 插件开发调试：

```bash
npm run build:desktop
npm run electron:start
```

主进程日志会打印 `[plugin:name]` 的 stdout/stderr 和 logger。

## 12. 插件流量上报

插件调用外部 API 时，主程序不会自动测量插件子进程的网络字节。插件需要自行统计实际请求/响应正文大小，然后通过宿主桥上报：

```js
await ctx.traffic.report({
  uploadedBytes: 1280,  // 插件/服务器 → 外部服务的请求正文字节
  downloadedBytes: 4096, // 外部服务 → 插件/服务器的响应正文字节
  internalUploadedBytes: 0,    // 其中发往内网网段的字节，默认 0
  internalDownloadedBytes: 1024 // 其中来自内网网段的字节，默认 0
});
```

字段：

- `uploadedBytes`：可选，非负整数；服务器/插件发往外部的字节数
- `downloadedBytes`：可选，非负整数；外部返回给服务器/插件的字节数
- `internalUploadedBytes`：可选，非负整数；`uploadedBytes` 中发往内网网段的字节数，默认 `0`
- `internalDownloadedBytes`：可选，非负整数；`downloadedBytes` 中来自内网网段的字节数，默认 `0`
- 内网字节数是对应总字节数的子集，不能超过总量；未提供或为 `0` 的部分归入公网
- 未提供的一项按 `0` 处理
- 数值必须是有限非负整数，否则本次 RPC 失败

上报后的效果：

1. 立即计入管理概览的**实时流量**内存计数；实时流速仍使用上报总量，不区分主程序/插件
2. 计入 `traffic_hourly` SQLite 小时桶，用于**每日流量**柱状图
3. 作为插件来源流量单独持久化：管理端当日和累计详情新增“来自插件流量”，内网/公网网段并排显示白色主程序数值和灰色插件汇报数值（不显示括号标签）
4. 与 HTTP 流量、aria2 离线下载流量使用同一套 `trafficRetentionDays` 清理规则（默认永久保留）

权限与限制：

- manifest 必须声明 Scope：

```json
{
  "name": "my-ai-plugin",
  "scopes": ["traffic.report"]
}
```

- 管理员必须在插件管理中授予 `traffic.report`；未授权时调用会返回“插件缺少权限：traffic.report”
- 主程序不会替插件抓包，也不会自动拆分 HTTP 头、TCP/TLS 开销；请上报实际正文字节
- 不要重复上报已经经过 CloudBox HTTP 路由的字节（这些由宿主自动统计）
- 推荐先读取完整响应正文或流式统计 chunk 大小，再调用 `report`；分多次调用时每次传本次增量

流式响应示例：

```js
const response = await fetch(upstreamUrl, { method: 'POST', body });
let downloadedBytes = 0;
for await (const chunk of response.body) {
  downloadedBytes += chunk.byteLength;
}
await ctx.traffic.report({
  uploadedBytes: Buffer.byteLength(body),
  downloadedBytes
});
```

该接口只做计数上报，不提供上传/下载代理、网络抓取或绕过 Scope 的通道。

---

---

## 13. 插件读取管理概览数据（1.1.0）

插件可通过以下只读接口获取管理端概览页的同一份数据：

```js
const overview = await ctx.system.getOverview();
const selectedDay = await ctx.system.getOverview({ date: '2026-12-25' });
```

参数：

- `input` 可省略
- `input.date` 可选，格式 `YYYY-MM-DD`；省略时返回今天
- 日期非法时本次 RPC 返回错误

返回结构：

```js
{
  generatedAt: 1798730000000,
  traffic: {
    current: {
      uploadedBytesPerSecond: 0,
      downloadedBytesPerSecond: 0
    },
    sinceStart: {
      uploadedBytes: 0,   // 自上次用户 Web 服务启动以来的累计
      downloadedBytes: 0
    },
    history: [
      // 最近 2 分钟，每秒 1 个点
      { at: 1798730000000, uploadedBytesPerSecond: 0, downloadedBytesPerSecond: 0 }
    ]
  },
  daily: {
    // 与 /api/admin/system/traffic 相同
    date: '2026-12-25',
    timezone: 'Asia/Shanghai',
    uploadedBytes: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    internalBytes: 0,
    publicBytes: 0,
    shareUploadedBytes: 0,
    shareDownloadedBytes: 0,
    shareBytes: 0,
    frpUploadedBytes: 0,
    frpDownloadedBytes: 0,
    frpBytes: 0,
    pluginUploadedBytes: 0,
    pluginDownloadedBytes: 0,
    pluginBytes: 0,
    pluginInternalBytes: 0,
    pluginPublicBytes: 0,
    mainInternalBytes: 0,
    mainPublicBytes: 0,
    cumulative: { /* 当前保留每日流量行的累计上传/下载、内网/公网、分享/frp，以及插件总量和主程序/插件拆分字段 */ },
    hours: [
      // 24 个小时桶
      { hour: 0, uploadedBytes: 0, downloadedBytes: 0, totalBytes: 0, internalBytes: 0, publicBytes: 0 }
    ]
  },
  resources: {
    current: {
      at: 1798730000000,
      cpuPercent: 0,
      memoryPercent: 0,
      memoryUsedBytes: 0,
      memoryTotalBytes: 0,
      diskReadBytesPerSecond: 0,
      diskWriteBytesPerSecond: 0,
      diskActivityPercent: 0
    },
    history: [
      // 最近 1 分钟，每秒 1 个点；页面图表取其中最近 30 秒
    ]
  }
}
```

说明：

- 该接口只读，不写入数据库、不改变任何流量或任务状态
- 不需要新的 Scope；与 `ctx.system.getStats()` 一样，仅对已安装并启用的受信插件开放
- `traffic.history` 是服务端内存中的最近 2 分钟窗口，`resources.history` 是最近 1 分钟窗口；服务重启后清空
- `traffic.sinceStart` 是本次用户 Web 服务启动后的内存累计值
- `daily.cumulative` 基于当前保留的 `traffic_hourly` 行；每日流量保留期由底层 `trafficRetentionDays` 控制（默认永久）
- 磁盘字段在非 Windows 环境或 typeperf 不可用时为 0
- 返回值可能随采样增加，插件应按字段读取，不要依赖固定数组长度

---

# English

## CloudBox Plugin Development & API

> Applies to version: 1.1.0  

### Contents

```text
Plugin Development & API
├── 1. Runtime model
├── 2. Directory layout
├── 3. manifest.json
├── 4. index.js and ctx
├── 5. HTTP routes
├── 6. Events
├── 7. Private storage
├── 8. Web theme and Web takeover
├── 9. Admin settings page
├── 10. Security boundaries
├── 11. Examples
```

---

### 1. Runtime model

Plugins run in a **separate child process**. The main process forwards requests, events and logs over IPC and never `require`s plugin code.

```text
CloudBox main process
  └── child_process.fork(plugin index.js)
        ├── HTTP route requests
        ├── core events
        └── plugin logs
```

A plugin crash does not directly bring down the main process; disabling a plugin sends shutdown and terminates the child process.

### 2. Directory layout

```text
plugins/
└── my-plugin/
    ├── manifest.json          # required
    ├── index.js               # required, exports activate(ctx)
    ├── admin-ui/
    │   └── index.html         # optional, admin settings page
    ├── web-theme.css          # optional, injects a Web theme
    └── web-override/
        ├── index.html         # optional, custom page wrapped in a sandbox iframe
        └── assets...
```

The plugin installation directory defaults to "System Settings → Plugin Directory".

### 3. manifest.json

```json
{
  "name": "ai-summary",
  "version": "1.0.0",
  "description": "Generate summaries with an external AI",
  "author": "CloudBox",
  "previews": [".json"],
  "adminUrl": "https://example.com/plugin-settings"
}
```

Fields:

- `name`: lowercase letters/digits/hyphens, 2–64 characters, used as the directory name and as part of the URL.
- `version`: non-empty string.
- `description` / `author`: optional.
- `previews`: optional, declares custom preview extensions.
- `adminUrl`: optional HTTP/HTTPS settings page; once configured, the plugin card shows a settings gear and calls the system browser to open it.
- If `admin-ui/index.html` exists, the plugin is also considered to have a settings page.

### 4. index.js and ctx

```js
module.exports = async function activate(ctx) {
  const router = ctx.createRouter();

  router.post('/generate', async (req) => {
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { ok: true, input: req.body },
    };
  });

  ctx.registerRouter('', router);

  ctx.on('file.uploaded', (payload) => {
    ctx.logger.info('uploaded', payload.path);
  });
};
```

#### What ctx provides

- `ctx.createRouter()`
- `ctx.registerRouter(prefix, router)`
- `ctx.on(event, handler)`
- `ctx.storage`
- `ctx.logger`
- `ctx.manifest`

### 5. HTTP routes

Routes are mounted at:

```text
/api/plugins/{name}/{prefix}
```

Request object:

```ts
{
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  user: { id: number; username: string; role: string } | null;
}
```

Response:

```ts
{
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}
```

Example:

```http
POST /api/plugins/ai-summary/generate
Content-Type: application/json
Cookie: cloudbox_session=...
X-CSRF-Token: ...

{"text":"text to summarize"}
```

Constraints:

- A CloudBox login session is required.
- Non-GET/HEAD requests require a CSRF token.
- If the plugin is not enabled/not running, returns 404 `PLUGIN_NOT_RUNNING`.
- Plugin exceptions return `PLUGIN_ERROR` and do not affect the main service.

### 6. Events

Available events:

- `file.uploaded`
- `file.deleted`
- `user.registered`
- `user.created`

Plugins can only subscribe; sending arbitrary events to the main process is not supported.

### 7. Private storage

Each plugin has its own directory:

```text
plugins/.storage/{name}
```

API:

```js
ctx.storage.get('apiKey', '');
ctx.storage.set('apiKey', '...');
ctx.storage.read('data.json');
ctx.storage.write('data.json', '{}');
ctx.storage.dir;
```

Plugins cannot read other plugins' or users' files through ctx.

### 8. Web theme and Web takeover

#### Theme

Place `web-theme.css`; once enabled, it is served by:

```http
GET /api/public/plugin-theme.css
```

The route returns the concatenation of all enabled themes and injects it into the Web `<head>`.

#### Web takeover

1. The plugin contains `web-override/index.html`.
2. Enable the plugin.
3. On the plugin page, turn on "Allow this plugin to take over the Web UI" and confirm the red warning.
4. When a user visits `/`, that HTML is returned.

Takeover pages can only communicate with the backend through standard `/api/*` (session + CSRF) and cannot access the local file system. CSP is set by CloudBox; assets go in `web-override/` and are referenced through `/plugin-web/{name}/...`.

### 9. Admin settings page

Two ways:

1. `admin-ui/index.html`:
   - Electron GUI: loaded in a sandboxed iframe via `plugin-admin://{name}/index.html`.
   - Web Admin edition: loaded via `/api/admin/plugins/{name}/admin/index.html`, protected by the admin session.
2. `manifest.adminUrl`: the settings gear on the right side of the plugin card calls the system browser to open the HTTP/HTTPS page.

When choosing `adminUrl`, the plugin must provide its own reachable Web service and authentication.

### 10. Security boundaries

- Separate child process, not VM-level isolation.
- The child process keeps only a minimal set of environment variables.
- Plugin route requests go through the main process's authentication and CSRF checks.
- Plugin storage is created by the main process and cannot access other plugins' or users' files.
- Importing a ZIP validates paths and rejects `../` and absolute paths; ZIPs are at most 20MB with at most 2000 entries.
- The Web Admin edition supports uploading a ZIP from the browser; folder import is still supported only in the GUI.
- Enabling/disabling, Web takeover and uninstalling all write audit logs.
- Global appearance writes require the manifest-declared, administrator-granted `appearance.write` scope. They reuse admin validation, asset import and the `appearance.changed` broadcast, and are audited as `plugin.personalization.*` with the plugin name.
- Install only trusted plugins, especially those that need Web takeover.

### 11. Examples

- `resources/plugins/ai-summary`: external AI summary + admin-ui.
- `resources/plugins/dark-neon-theme`: CSS theme injection.
- Plugin development and debugging:

```bash
npm run build:desktop
npm run electron:start
```

The main process logs print the `[plugin:name]` stdout/stderr and logger.

---

## 12. 平台级 ctx API（1.0.3）

插件通过宿主白名单 RPC 使用以下能力；均为 Promise：

| 分类 | API | 说明 |
|---|---|---|
| 配置 | `ctx.config.get/set` | 插件私有配置 |
| 调度 | `ctx.schedule(cron, handler)` | 5 段 cron，进程内执行 |
| 系统 | `ctx.system.getStats()` / `ctx.system.getOverview(input?)` | CPU、内存、在线人数、uptime；概览页流量/每日/资源指标 |
| 外观 | `ctx.appearance.get/update/importAsset/removeAsset/applyPreset/reset` | 读取或修改主题色、UI 底色、不透明度、渐变、蒙版、字体与背景；写入需 `appearance.write` Scope；`appearance.changed` 事件 |
| 安全只读 | `ctx.security.getBannedList()` | 当前封禁列表；无写接口 |
| 日志 | `ctx.logger.info/warn/error` | 转发到主进程日志 |
| 用户 | `getInfo / updateQuota / getMeta / setMeta` | 配额、64KB JSON 元数据 |
| 文件 | `read / write / list / getUrl / preparePreview / inspect / copyShared` | 文本读写、目录、1 小时内部直链；全部 safePath；预览需 `file.preview` Scope |
| 流量 | `ctx.traffic.report(input)` | 上报插件外部请求/响应正文流量，需 `traffic.report` Scope |
| 设置 | `ctx.settings.get/set` | 仅非安全设置白名单，见第 17 节 |
| AI | `registerTool / injectPrompt` | 注册工具和系统提示词 |
| 事件 | `ctx.on(event, handler)` | file.uploaded、security.banned 等 |
| UI | `ctx.ui.registerComponent` / `ctx.ui.resolveToken` | Web 悬浮按钮、slot token 换用户，sandbox iframe |
| FRP | `ctx.frp.status/start/stop/restart` | 控制 FRP 服务 |

插件页面放在 `web-ui/index.html`，宿主通过 `postMessage` 发送：

```js
{ type: 'cloudbox:init', token, user: { id, username, role }, appearance: { theme, themePreference, accentColor, opacity, opacitySecondary, font, backgroundDark, backgroundLight } }
```

`appearance` 的字段和后续 `cloudbox:appearance` 同步消息见第 16 节。

不能调用：修改 WAF/安全模式、封禁/解封、清除安全计数。

## 12. Platform ctx API (1.0.9)

All capabilities are asynchronous and whitelisted by the host:

| Category | API | Notes |
|---|---|---|
| Config | `ctx.config.get/set` | Per-plugin storage |
| Scheduling | `ctx.schedule(cron, handler)` | 5-field cron, child-process timer |
| System | `ctx.system.getStats()` / `ctx.system.getOverview(input?)` | CPU, memory, online users, uptime; overview traffic/daily/resource metrics |
| Appearance | `ctx.appearance.get/update/importAsset/removeAsset/applyPreset/reset` | Read or change accent, UI base, opacity, gradients, mask, font and backgrounds; writes require the `appearance.write` scope; `appearance.changed` event |
| Security (read-only) | `ctx.security.getBannedList()` | No ban/unban/WAF write API |
| Logging | `ctx.logger.info/warn/error` | Forwarded to host logs |
| Users | `getInfo / updateQuota / getMeta / setMeta` | Quota and 64KB JSON metadata |
| Files | `read / write / list / getUrl / preparePreview / inspect / copyShared` | UTF-8 text, safePath, 1-hour internal link; preview requires `file.preview` scope |
| Traffic | `ctx.traffic.report(input)` | Reported external request/response body bytes; optional `internalUploadedBytes` / `internalDownloadedBytes` classify the internal subset; `traffic.report` scope |
| Settings | `ctx.settings.get/set` | Non-security allowlist, see section 17 |
| AI | `registerTool / injectPrompt` | Native assistant tools/prompts |
| Events | `ctx.on(event, handler)` | `file.uploaded`, `security.banned`, etc. |
| UI | `ctx.ui.registerComponent` / `ctx.ui.resolveToken` | Web slot and slot-token user resolution, sandbox iframe |
| FRP | `ctx.frp.status/start/stop/restart` | FRP service control |

`ctx.traffic.report()` totals include the internal subset. If the optional internal fields are omitted, the reported bytes are treated as public. Daily and cumulative traffic expose `pluginUploadedBytes`, `pluginDownloadedBytes`, `pluginBytes`, `pluginInternalBytes`, `pluginPublicBytes`, `mainInternalBytes` and `mainPublicBytes`; the real-time rate panel still uses only the total.

Custom UI lives in `web-ui/index.html`; the host posts:

```js
{ type: 'cloudbox:init', token, user: { id, username, role }, appearance: { theme, themePreference, accentColor, opacity, opacitySecondary, font, backgroundDark, backgroundLight } }
```

See section 16 for appearance fields and `cloudbox:appearance` updates.

Forbidden: modifying WAF/security mode, banning/unbanning, clearing security counters.


## 12. 下载能力与 Scope（1.0.5 起）

插件必须在 manifest.json 声明 scope，并由管理员在“插件”页面授权，否则调用直接返回 403。

```json
{
  "scopes": ["download.read", "download.write"]
}
```

### API

```js
const tasks = await ctx.download.list(userId);
const peers = await ctx.download.getPeers(taskId);
const created = await ctx.download.create(userId, url, targetPath);
await ctx.download.pause(taskId);
await ctx.download.cancel(taskId);
```

- download.read：list / getPeers
- download.write：create / pause / cancel
- create 内部走与 Web 相同的 SSRF、队列和配额逻辑。
- 未声明 scope 或管理员未勾选授权时，宿主返回“插件缺少权限：download.read/write”。

### 事件

```js
ctx.on('download.started', (payload) => { /* taskId, userId, url, name, kind */ });
ctx.on('download.completed', (payload) => { /* taskId, userId, files, bytes */ });
```

## 13. 1.0.9 兼容性说明

- 1.0.9 未新增或删除插件 API，也未改变 manifest/scope 语义。
- 1.0.5 引入的 `download.read` / `download.write` scope 继续有效。
- 管理端设置、主题和任务队列调整不影响插件运行时。
- 插件仍通过 `ctx.download.*` 使用与 Web 相同的 SSRF、配额和队列逻辑。

### 13. Compatibility in 1.0.9

- 1.0.9 adds and removes no plugin APIs and does not change manifest/scope semantics.
- The `download.read` / `download.write` scopes introduced in 1.0.5 remain valid.
- Admin settings, theme and task-queue changes do not affect the plugin runtime.
- Plugins continue to use the same SSRF, quota and queue logic as the Web UI through `ctx.download.*`.

## 14. UI Slot 身份与 tokenAuth（1.1.0）

`web-ui/index.html` 运行在 `sandbox="allow-scripts allow-forms"` iframe 中，没有同源 Cookie 访问权限。需要调用插件 API 的 slot UI 应在 manifest 声明：

```json
{
  "tokenAuth": true
}
```

宿主调用 `GET /api/plugins/slots` 时会为每个已启用 slot 生成短期 token，通过 `postMessage` 发送：

```js
{ type: 'cloudbox:init', token, user: { id, username, role }, appearance: { /* see section 16 */ } }
```

插件前端调用自己的 tokenAuth 路由时携带：

```http
X-Auth-Token: <宿主传入的 token>
```

宿主对声明 `tokenAuth: true` 的插件路由提供 CORS 预检支持，并在请求中转发 `x-auth-token`。插件后端必须调用宿主接口重新确认身份，不得使用前端传入的 `username/userId`：

```js
const user = await ctx.ui.resolveToken(token);
if (!user || user.status !== 'active') return { status: 401, body: { message: '未登录' } };
```

`ctx.ui.resolveToken(token)` 只接受由宿主为该插件签发、未过期的 slot/UI token，返回公开用户对象或 `null`。当前 slot token 有效期为 24 小时；`ctx.ui.registerComponent` 的入口、iframe 资源、`ctx.ui.resolveToken` 和 CORS 只对已启用插件生效。

参考实现：`plugins/chat-room`（固定 200 条内存环形消息、2 秒单飞轮询、per-IP 30 条/分钟、纯文本 `textContent` 渲染）。

## 15. Overview metrics for plugins (1.1.0)

Plugins can read the same aggregate data used by the admin overview page:

```js
const overview = await ctx.system.getOverview();
const selectedDay = await ctx.system.getOverview({ date: '2026-12-25' });
```

- `input` is optional; `input.date` is an optional `YYYY-MM-DD` date (defaults to today).
- `traffic.current` contains the latest 1-second upload/download rates; `traffic.sinceStart` is the in-memory total since the last user Web service start; `traffic.history` retains the last 2 minutes at 1-second resolution.
- `daily` has the same shape as `/api/admin/system/traffic`: selected-day upload/download totals, private/public split, direct-link/FRP dimensions, 24 hourly buckets, and `cumulative` totals over currently retained daily rows.
- `resources.current` and `resources.history` contain CPU, RAM, disk read/write rate and disk activity time. The server keeps 1 minute in memory; the UI displays the last 30 seconds.
- Read-only, no new Scope is required (same trusted-plugin model as `ctx.system.getStats()`).
- `traffic.sinceStart` resets when the user Web service restarts; `daily.cumulative` follows `trafficRetentionDays` (default 0 = keep forever). Disk fields are 0 on non-Windows hosts or when `typeperf` is unavailable.

## 16. 主题、字体与外观同步及写入（1.1.0）

插件可以读取宿主当前的主题色、UI 底色、渐变、蒙版、不透明度、字体与背景元数据，并在外观变化时自动收到通知。读取 `ctx.appearance.get()` 不需要额外 Scope；声明并获得 `appearance.write` Scope 后，还可以修改管理端“个性化设置”中的全部配置和素材。

宿主自身新增窗口、页面或外观字段时的约定见 [外观系统开发规范](APPEARANCE_GUIDE.md)。

### 插件后端读取

```js
const appearance = await ctx.appearance.get();
// {
//   enabled: true,                   // 个性化总开关；关闭时以下字段回落默认值
//   accentColor: '#16a394',          // 兼容旧版的单一主题色别名；新插件优先使用 accentColorDark / accentColorLight
//   accentColorDark: '#16a394',      // 深色模式主题色；空字符串表示使用默认主题色
//   accentColorLight: '#16a394',     // 浅色模式主题色；空字符串表示使用默认主题色
//   accentColorAuto: false,          // true 时从当前主题背景图提取 Vibrant 风格主色作为主题色
//   opacity: 0.86,                   // 一级窗口表面不透明度，0.4–1
//   opacitySecondary: 1,             // 二级及以上窗口表面不透明度，0.4–1
//   uiColorDark: '',             // 深色模式 UI 底色；空字符串表示默认
//   uiColorLight: '',            // 浅色模式 UI 底色；空字符串表示默认
//   uiColorAuto: false,               // true 时从当前主题背景图提取 Vibrant 风格主色并派生深/浅 UI 底色
//   gradients: {                      // 所有渐变共用的对应色；空字符串使用各目标 v1.0.9 默认色
//     auto: false,                    // true 时按当前模式主题色派生一个统一颜色
//     colorDark: '', colorLight: ''
//   },
//   maskEnabled: false,              // 背景与 UI 之间是否启用蒙版
//   maskOpacity: 0.35,               // 蒙版颜色不透明度，0–1
//   maskBlur: 8,                     // 背景模糊度，0–40 px
//   font: {
//     name: '荆南波波黑-Bold.ttf',
//     mimeType: 'font/ttf',
//     size: 5566048,
//     updatedAt: 1798356399823,
//     url: '/api/public/personalization/asset/font?v=1798356399823'
//   } | null,
//   backgroundDark: { ... } | null,
//   backgroundLight: { ... } | null
// }
```

字段说明：

- `font`、`backgroundDark`、`backgroundLight` 都是公开素材元数据，包含版本化 `url`，不包含服务器文件路径或 data URL
- `enabled` 为 `false` 表示管理员关闭了个性化总开关；公开外观接口会返回默认外观值（空主题色、1.0 不透明度、无字体/背景），插件应按默认外观呈现
- `accentColorDark` / `accentColorLight` 分别对应深色/浅色模式的手动主题色，空字符串表示使用默认主题色；`accentColor` 为兼容旧版插件的别名（优先返回深色主题色，其次浅色主题色），新插件应使用拆分后的字段
- `accentColorAuto` 与 `uiColorAuto` 为 `true` 时，前端会从当前主题的背景图提取 Vibrant 风格鲜明主色：`accentColorAuto` 用该主色作为当前模式的主题色并保持白字可读（当前图没有明显彩色或缺失时会尝试另一主题背景图，仍无则回退到该模式保存的手动主题色或默认主题色），`uiColorAuto` 用该主色在 OKLCH 中派生深/浅模式的极低彩度界面底色；目标色相取清理后的主题色相、不做偏移，深色 `L≈0.245`、`C` 0.008–0.020，浅色 `L≈0.972`、`C` 0.002–0.006，避免低彩度底色出现偏褐/偏橄榄的脏色（背景图没有明显彩色时生成中性底色，没有背景图时回退到手动底色或默认底色）
- `gradients` 保存所有渐变共用的深/浅对应色与 `auto` 开关。插件读取的是保存值，不是最终解析颜色；设置颜色时统一覆盖头像、容量条、用户 Web 登录页、管理端初始化页和用户 Web 登录后主页，留空时各目标回退自己的 v1.0.9 默认色。`gradients.auto=true` 时前端按当前模式生效主题色在 OKLCH 中派生一个统一对应色（色相偏移约 `-40°`），并回退手动色或默认色。不要在插件中另建一套自动派生缓存
- `opacity` 与 `opacitySecondary` 表示窗口**表面**不透明度；文字和控件应保持完全不透明
- `ctx.appearance.get()` 只读，不需要新 Scope，属于公开外观元数据；写入接口见下文，需要 `appearance.write` Scope
- `ctx.appearance.get()` 返回服务器保存的外观数据与自动开关，不包含某个浏览器当前解析出的深色/浅色模式、Vibrant 取色结果或界面底色；当前模式通过前端消息提供，自动取色的最终颜色由前端按当前主题计算

### 插件后端写入（需 `appearance.write` Scope）

插件必须在 `manifest.json` 中声明，并由管理员在插件管理中授予：

```json
{
  "scopes": ["appearance.write"]
}
```

未声明或未授权时，写入调用会抛出“插件缺少权限：appearance.write”；`ctx.appearance.get()` 仍可正常读取。管理员插件页的“插件权限范围”会显示该权限（同时补齐 `file.preview`、`traffic.report` 的授权项）。

#### 更新颜色、不透明度、渐变和蒙版

```js
const saved = await ctx.appearance.update({
  enabled: true,
  accentColorDark: '#16a394',
  accentColorLight: '#16a394',
  accentColorAuto: false,
  opacity: 0.86,
  opacitySecondary: 0.96,
  uiColorDark: '#0a0a0a',
  uiColorLight: '#f8fafc',
  uiColorAuto: false,
  gradients: { auto: false, colorDark: '', colorLight: '' },
  maskEnabled: true,
  maskOpacity: 0.4,
  maskBlur: 1,
});
```

- `update(input)` 支持部分更新，省略的字段保持当前值；`opacity` 也可省略。可写字段为：`enabled`、`accentColor`（兼容别名）、`accentColorDark`、`accentColorLight`、`accentColorAuto`、`opacity`、`opacitySecondary`、`uiColorDark`、`uiColorLight`、`uiColorAuto`、`gradients`、`maskEnabled`、`maskOpacity`、`maskBlur`。
- `accentColorDark` / `accentColorLight` / `uiColorDark` / `uiColorLight` / `gradients.colorDark` / `gradients.colorLight` 传空字符串就是清除该模式的手动颜色并恢复默认色，不需要额外的单字段 reset 接口；`reset()` 仅用于整体恢复默认。
- `gradients` 支持只传 `auto` / `colorDark` / `colorLight` 的子集。`accentColor` 只在没有同时传 `accentColorDark` / `accentColorLight` 时生效，会同时设置深浅两个手动主题色。
- `backgroundDark`、`backgroundLight`、`font` 不能通过 `update()` 直接改，必须使用下面的素材接口；未知字段会报错。
- 返回值和 `ctx.appearance.get()` 相同（公开元数据，不含素材 data URL）。

#### 背景图、字体、示例预设与恢复默认

```js
const bytes = await fs.promises.readFile(path.join(ctx.storage.dir, 'night.png'));
const afterImport = await ctx.appearance.importAsset('background-dark', 'night.png', bytes);
const afterRemove = await ctx.appearance.removeAsset('background-light');
const afterPreset = await ctx.appearance.applyPreset();
const afterReset = await ctx.appearance.reset();
```

- `importAsset(kind, name, bytes)`：`kind` 为 `background-dark`、`background-light` 或 `font`；`bytes` 为 `Uint8Array`、`Buffer` 或 `ArrayBuffer`。背景支持 PNG / JPEG / WebP / GIF，字体支持 WOFF2 / WOFF / TTF / OTF；文件格式、大小上限和 storage 写入复用管理端 `AdminPersonalizationService.importAsset()` 的校验。
- `removeAsset(kind)`：移除对应素材并恢复该位置的默认显示。
- `applyPreset()`：应用安装包自带的示例个性化（深/浅背景、示例字体、主题色与不透明度）。
- `reset()`：等同管理端“恢复默认”，清除颜色、渐变、不透明度、蒙版、背景和字体，并重新启用个性化。
- 所有写入都通过管理端同一服务执行，保存后会广播 `appearance.changed`，管理端和用户 Web 会通过现有接口即时读取新外观。审计动作以 `plugin.personalization.*` 记录，包含插件名。
- 自动轮换可在插件后端注册 `ctx.schedule(expression, handler)`（5 段 cron，进程内执行），在回调中调用 `update()` / `importAsset()`；插件进程重启后需要重新注册计划。

### 外观变化事件

```js
ctx.on('appearance.changed', (appearance) => {
  // appearance 与 ctx.appearance.get() 返回结构相同
  ctx.logger.info('appearance changed', appearance.accentColor);
});
```

管理员保存主题色/不透明度/UI 底色/渐变/蒙版、导入或移除字体、导入或移除深/浅背景，或获得 `appearance.write` 的插件调用上述写入接口时，主程序都会广播 `appearance.changed`。事件是单向通知，不包含 token、用户隐私或素材二进制。

### 插件前端读取与同步

`web-ui/index.html` 与 `web-override/index.html` 的 `cloudbox:init` 消息新增 `appearance`：

```js
{
  type: 'cloudbox:init',
  token: '<短期 token>',
  user: { id, username, role },
  appearance: {
    enabled: true,
    theme: 'dark',                 // 当前解析后的深/浅模式
    themePreference: 'system',     // light | dark | system
    accentColor: '#16a394',
    accentColorDark: '#16a394',
    accentColorLight: '#16a394',
    accentColorAuto: false,
    opacity: 0.86,
    opacitySecondary: 1,
    uiColorDark: '',
    uiColorLight: '',
    uiColorAuto: false,
    gradients: {
      auto: false,
      colorDark: '', colorLight: ''
    },
    maskEnabled: false,
    maskOpacity: 0.35,
    maskBlur: 8,
    font: { name, mimeType, size, updatedAt, url } | null,
    backgroundDark: { ... } | null,
    backgroundLight: { ... } | null
  }
}
```

外观后续变化时，宿主会发送：

```js
{
  type: 'cloudbox:appearance',
  appearance: { /* 与 init 中 appearance 相同 */ }
}
```

触发时机：

- 管理员保存主题色、一级/二级窗口不透明度
- 管理员导入或移除字体、深色背景、浅色背景
- 用户切换深色/浅色/跟随系统，或系统配色变化
- 插件打开时也会收到最新快照

示例：

```js
window.addEventListener('message', async (event) => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || (data.type !== 'cloudbox:init' && data.type !== 'cloudbox:appearance')) return;
  const a = data.appearance;
  if (!a) return;
  const root = document.documentElement;
  root.dataset.theme = a.theme;
  root.style.setProperty('--plugin-accent', a.accentColor || '#4f46e5');
  root.style.setProperty('--plugin-window-opacity', String(a.opacity));
  root.style.setProperty('--plugin-dialog-opacity', String(a.opacitySecondary));
  if (a.font) {
    const face = new FontFace('CloudBox Plugin Font', `url("${a.font.url}")`);
    await face.load();
    document.fonts.add(face);
    root.style.setProperty('--plugin-font', '"CloudBox Plugin Font", sans-serif');
  } else {
    root.style.removeProperty('--plugin-font');
  }
});
```

注意：

- 插件在 `sandbox` iframe 中运行，宿主的 CSS 不会进入 iframe；必须监听上面的消息并自己应用样式
- 字体 URL 与外观素材接口已允许跨源读取（`Access-Control-Allow-Origin: *`），可直接用于 `FontFace` / `@font-face`
- 一级窗口可参考 `a.opacity`，弹窗/确认框等二级窗口应参考 `a.opacitySecondary`，不要叠加；文字、按钮、输入框的不透明度应保持 1
- `web-override` 包装页同样会发送 `cloudbox:init.appearance` 与 `cloudbox:appearance`

## 17. 插件可读写的宿主设置（1.1.0）

`ctx.settings.get/set` 仅接受以下非安全设置；越权 key 会直接抛错：

```text
allow_public_registration
user.defaultQuotaBytes             （别名 defaultQuotaBytes）
allow_user_preview_image
allow_user_preview_video
allow_user_preview_pdf
allow_user_preview_office
allow_user_extract
allow_user_scan
allow_user_compress
allow_user_download
allow_user_bt
allow_user_direct_share
allow_user_archive_preview
allow_guest_mode
allow_user_webdav
allow_user_certificate
```

其中 `allow_user_webdav`、`allow_user_certificate` 是 1.1.0 新增的用户功能开关；`allow_user_download`、`allow_user_bt` 同步补齐到插件设置白名单。安全策略、WAF、扫描策略和网络控制仍不开放。

## 16. Appearance (theme/font) read/write API (1.1.0) — English

Plugins can read and subscribe to the host appearance without a scope. With the `appearance.write` scope, declared in the manifest and granted by an administrator, a plugin can change every setting exposed by the admin Personalization panel:

```js
const appearance = await ctx.appearance.get();
ctx.on('appearance.changed', (next) => { /* same shape */ });
```

Shape: `{ enabled, accentColor, accentColorDark, accentColorLight, accentColorAuto, opacity, opacitySecondary, uiColorDark, uiColorLight, uiColorAuto, gradients, maskEnabled, maskOpacity, maskBlur, font, backgroundDark, backgroundLight }`. Font and background entries contain `{ name, mimeType, size, updatedAt, url }` or `null`; URLs are public and versioned. `accentColorDark === ''` and `accentColorLight === ''` keep the default accent for the corresponding theme; `accentColor` is a legacy alias (dark if set, otherwise light). `enabled === false` means the master switch is off; public appearance values and `ctx.appearance.get()` fall back to defaults. `accentColorAuto === true` derives the accent from the active background image's Vibrant-style swatch; `uiColorAuto === true` derives OKLCH dark/light UI surfaces from that same swatch. `gradients` contains `auto` and one shared dark/light counterpart pair; when `auto` is true the frontend derives that shared colour from the effective theme accent in the same accent-resolution pass. The frontend applies the resolved colors through CSS state, while `ctx.appearance.get()` exposes the flags and saved manual fallback colours.

For sandboxed `web-ui` and `web-override` iframes, `cloudbox:init` now includes `appearance` with additional `theme` (`light`/`dark`) and `themePreference` (`light`/`dark`/`system`). On changes the host sends:

```js
{ type: 'cloudbox:appearance', appearance: { /* full snapshot */ } }
```

The plugin must apply these values itself (host CSS does not cross the iframe boundary). Use `opacity` for primary windows and `opacitySecondary` for dialogs/secondary windows; keep text and controls fully opaque. Public personalization metadata and assets allow cross-origin reads for fonts.

### Backend writes (requires `appearance.write`)

Declare the scope in `manifest.json`; it must also be granted on the plugin management page:

```json
{
  "scopes": ["appearance.write"]
}
```

Without the grant, write calls reject with `插件缺少权限：appearance.write`; `ctx.appearance.get()` remains available.

```js
const saved = await ctx.appearance.update({
  enabled: true,
  accentColorDark: '#16a394',
  accentColorLight: '#16a394',
  accentColorAuto: false,
  opacity: 0.86,
  opacitySecondary: 0.96,
  uiColorDark: '#0a0a0a',
  uiColorLight: '#f8fafc',
  uiColorAuto: false,
  gradients: { auto: false, colorDark: '', colorLight: '' },
  maskEnabled: true,
  maskOpacity: 0.4,
  maskBlur: 1,
});

const bytes = await fs.promises.readFile(path.join(ctx.storage.dir, 'night.png'));
await ctx.appearance.importAsset('background-dark', 'night.png', bytes);
await ctx.appearance.removeAsset('background-light');
await ctx.appearance.applyPreset();
await ctx.appearance.reset();
```

- `update(input)` is a partial patch; omitted fields keep their saved values. It accepts `enabled`, `accentColor` (legacy alias), `accentColorDark`, `accentColorLight`, `accentColorAuto`, `opacity`, `opacitySecondary`, `uiColorDark`, `uiColorLight`, `uiColorAuto`, `gradients` (`auto`, `colorDark`, `colorLight`, each optional), `maskEnabled`, `maskOpacity` and `maskBlur`. Unknown fields are rejected. Assets and font cannot be changed through `update()`.
- Passing an empty string for `accentColorDark` / `accentColorLight` / `uiColorDark` / `uiColorLight` / `gradients.colorDark` / `gradients.colorLight` clears that manual colour and restores its default. No separate per-field reset endpoint is needed; `reset()` restores the entire appearance.
- `importAsset(kind, name, bytes)` accepts `kind` = `background-dark`, `background-light`, or `font`, and `bytes` as `Uint8Array`, `Buffer`, or `ArrayBuffer`. Backgrounds accept PNG / JPEG / WebP / GIF; fonts accept WOFF2 / WOFF / TTF / OTF. Type, size limits and atomic storage are the same as the admin panel. `removeAsset(kind)` removes a saved asset.
- `applyPreset()` applies the bundled example personalization; `reset()` restores all personalization defaults and removes custom assets.
- Every write returns the public appearance shape, emits `appearance.changed`, and is audited as `plugin.personalization.*` with the plugin name. It goes through the same `AdminPersonalizationService` validation as admin writes.
- A plugin can register a 5-field cron callback with `ctx.schedule(expression, handler)` and call these methods from it to rotate suites; the schedule is in-process and must be registered again after a plugin restart.

## 17. Host settings allowlist (1.1.0) — English

`ctx.settings.get/set` accepts only the allowlisted non-security keys listed in section 17 above (public registration, default quota, preview/extract/scan/compress/download/BT/direct-share/archive-preview/guest-mode/WebDAV/certificate user flags). `allow_user_webdav` and `allow_user_certificate` are new in 1.1.0; `allow_user_download` and `allow_user_bt` were also added to keep the user-feature allowlist complete.

---

## 18. 安全桥接：SecretBox、宿主审计、WebSocket 与管理端 API（新增）

这些是通用插件运行时扩展，不包含任何具体业务逻辑；`plugins/ssh-gateway` 是首个使用者。

### 18.1 生命周期与 Web 入口

- `activate(ctx)` 可以返回一个清理函数（同步或异步）。子进程收到 `shutdown` 时会先执行它，再退出；清理函数适合关闭连接、定时器和内存中的票据。
- `manifest.json` 支持 `"webUiRequiresEnabled": true`。声明后，插件被禁用/停止时 `/plugin-web/{name}/...` 的所有 `web-ui` 资源返回 404；未声明该字段的既有插件保持原来的静态资源行为。`tokenAuth: true` 仍用于启用 `X-Auth-Token` 和 `Authorization: Bearer` 外部路由。

### 18.2 `ctx.secrets.encrypt/decrypt`

```js
const ciphertext = await ctx.secrets.encrypt('plain secret');
const plaintext = await ctx.secrets.decrypt(ciphertext);
```

- 使用宿主 SecretBox（AES-256-GCM）加解密；插件进程拿不到密钥文件路径或密钥本身。
- 参数都必须是字符串；加密内容上限 64 KiB。`decrypt` 只接受由 `encrypt` 产生的 `enc:v1:` 密文，格式错误或无法解密时抛错。插件应把密文写入自己的私有 storage，日志、错误响应和前端 API 不得回显明文或密文。

### 18.3 `ctx.audit.record/list`

```js
await ctx.audit.record({
  action: 'target.create',
  result: 'success',              // success | denied | error
  actorType: 'admin',             // admin | user | system | anonymous
  actorId: 3,
  targetType: 'ssh-target',
  targetId: 'tgt_123',
  ip: '192.168.1.20',
  detail: { targetName: 'MC VM' },
});
const ownEvents = await ctx.audit.list({ limit: 100, offset: 0 });
```

- `action` 只使用点号/连字符等标识符；宿主实际写入 `plugin.{name}.{action}`。`ctx.audit.list` 只能读取本插件自己的事件（同一前缀），`limit` 1–500。
- API Token 调用方请使用 `actorType: 'system'`，并在 `detail` 中写入 `apiTokenId`/`apiTokenName` 以保留可归属身份；宿主审计模型为 `admin | user | system | anonymous`。
- `detail` 会截断过深/过长内容，并自动屏蔽名为 password、passphrase、privateKey、secret、authorization、token、ciphertext、credential 的键（以及含 password/passphrase/privateKey/secret/authorization/credential 的键名）。插件仍不应写入终端输入输出、Token 明文或凭据。

### 18.4 `ctx.registerWebSocket(path, handlers)`

```js
ctx.registerWebSocket('/ws', {
  async authorize(meta) {
    // meta: { path, origin, ip, query, secure, host }
    if (!validOneTimeTicket(meta.query.ticket, meta.origin)) {
      return { ok: false, status: 401, code: 'TICKET_INVALID', message: '票据无效' };
    }
    return { ok: true };
  },
  onOpen(conn, meta) {
    conn.send('hello');                 // string -> text frame; Buffer/Uint8Array -> binary frame
    conn.close(1000, 'done');
  },
  onMessage(conn, data, isBinary) {},
  onClose(conn, code, reason) {},
});
```

- WebSocket URL 为 `/api/plugins/{name}{path}`。宿主在升级前检查插件已启用且运行，并在 `authorize` 返回后再次检查，再转发握手；插件停用/卸载/子进程退出时宿主关闭该插件全部 WebSocket。插件必须自己校验一次性票据、来源 Origin、资源限制与权限。
- `authorize` 可返回 `{ ok: false, status, code, message }`；宿主用该 HTTP 状态拒绝升级。`conn.send/close` 是异步发送到宿主的消息；`onClose` 在客户端关闭或宿主关闭时触发。宿主不把浏览器的 Cookie 或 Authorization 头传给插件 WebSocket 处理函数。
- WebSocket 升级不经过 Express 的 `/api` 限流、IPS 与 WAF 中间件。插件应在 `authorize`/`onOpen` 中完成自己的来源、票据、限流与并发检查；不要无条件允许任意 Origin。
- `onOpen`/`onMessage` 中的异步错误不会替插件自动结束连接；请在插件内 `try/catch` 并调用 `conn.close()`。

### 18.5 管理端插件 API 鉴权桥

管理端 sandbox iframe（Electron 的 `plugin-admin://`，或 Web 管理端的 `/plugin-admin-ui/{name}/index.html`）没有管理端 Cookie，也没有 preload。Web 管理端只在公开路径提供不含秘密数据的静态 UI 文件（CSP 限制只能由管理端源嵌入）；插件数据 API 仍必须鉴权。宿主提供以下通用桥，插件必须自行在服务端校验 `req.admin === true`：

- Web 管理端：`/api/admin/plugins/{name}/proxy/*`，仅管理员会话 + CSRF 可访问，转发到子进程的同名路径（含查询串），并注入 `req.admin = true`、`req.user = { id, username, role: 'admin' }`、`req.ip`。普通 `/api/plugins/{name}/admin/*` 不会带 `admin` 断言。
- Electron / 管理端渲染层：`api.plugins.adminRequest({ name, method, path, body })`（IPC `plugins:admin-request`），同样经管理员会话校验后转发。
- 管理端 iframe 可通过父窗口消息使用该桥（`PluginsPage.tsx` 已实现）：

```js
parent.postMessage({
  type: 'cloudbox:plugin-admin-request', id: 'req-1', plugin: 'my-plugin',
  method: 'POST', path: '/admin/thing', body: { enabled: true },
}, '*');
// 父窗口验证 event.source === 当前 iframe.contentWindow 且 plugin 与当前插件一致，
// 只代理该插件自己的管理 API，然后回传：
// { type: 'cloudbox:plugin-admin-response', id: 'req-1', ok: true, status: 200, body: {...} }
// 父窗口/桥接失败时 ok: false、status: 502、error: '...'。
```

父窗口不会把任意管理端 API 暴露给 iframe。不要把管理员密码、管理会话 Cookie 或 Token 放进 URL。

### 18.6 外部路由的 `Authorization: Bearer`

- 对声明 `tokenAuth: true` 的插件，外部路由同时接受 `X-Auth-Token` 与 `Authorization: Bearer ...`，并将后者原样转发给插件；响应带 `Access-Control-Allow-Origin: *` 和允许的 `x-auth-token, authorization, content-type` 头。`/api` 全局限流、IPS/WAF 仍在外部路由之前执行。
- 普通会话插件路由仍会剥离 `Authorization`，不会把它当作 CloudBox 登录凭据。`X-Auth-Token` 的身份解析仍由插件调用 `ctx.ui.resolveToken` 完成。

---

## 18. Security bridges: SecretBox, host audit, WebSocket and admin API (new)

These are generic plugin-runtime capabilities; no application-specific logic lives in core. `plugins/ssh-gateway` is the first consumer.

### 18.1 Lifecycle and Web entry

- `activate(ctx)` may return a cleanup function (sync or async). The child runs it when it receives `shutdown`, before exiting; close connections, timers and in-memory tickets there.
- `manifest.json` supports `"webUiRequiresEnabled": true`. When declared, all `/plugin-web/{name}/...` `web-ui` assets return 404 while the plugin is disabled/stopped. Existing plugins that do not declare it keep the previous static-asset behavior. `tokenAuth: true` still enables the `X-Auth-Token` and `Authorization: Bearer` external route.

### 18.2 `ctx.secrets.encrypt/decrypt`

```js
const ciphertext = await ctx.secrets.encrypt('plain secret');
const plaintext = await ctx.secrets.decrypt(ciphertext);
```

- Uses the host SecretBox (AES-256-GCM); the plugin process never receives key material or its file path.
- Inputs must be strings; encrypted content is capped at 64 KiB. `decrypt` only accepts `enc:v1:` ciphertext produced by `encrypt` and fails closed on malformed/undecryptable input. Store ciphertext only in plugin-private storage; never expose plaintext or ciphertext in logs, errors or frontend APIs.

### 18.3 `ctx.audit.record/list`

```js
await ctx.audit.record({
  action: 'target.create', result: 'success', actorType: 'admin', actorId: 3,
  targetType: 'ssh-target', targetId: 'tgt_123', ip: '192.168.1.20',
  detail: { targetName: 'MC VM' },
});
const ownEvents = await ctx.audit.list({ limit: 100, offset: 0 });
```

- The host writes `plugin.{name}.{action}`. `ctx.audit.list` is restricted to the plugin's own prefix; `limit` is 1–500.
- API-token callers use `actorType: 'system'` and put `apiTokenId`/`apiTokenName` in `detail`; the host audit model remains `admin | user | system | anonymous`.
- `detail` is depth/length limited and redacts keys named password, passphrase, privateKey, secret, authorization, token, ciphertext or credential (and keys containing password/passphrase/privateKey/secret/authorization/credential). Plugins must still avoid terminal I/O, plaintext tokens and credentials in audit.

### 18.4 `ctx.registerWebSocket(path, handlers)`

```js
ctx.registerWebSocket('/ws', {
  async authorize(meta) {
    // meta: { path, origin, ip, query, secure, host }
    if (!validOneTimeTicket(meta.query.ticket, meta.origin)) {
      return { ok: false, status: 401, code: 'TICKET_INVALID', message: 'invalid ticket' };
    }
    return { ok: true };
  },
  onOpen(conn, meta) { conn.send('hello'); conn.close(1000, 'done'); },
  onMessage(conn, data, isBinary) {},
  onClose(conn, code, reason) {},
});
```

- URL: `/api/plugins/{name}{path}`. The host verifies enabled/running before the upgrade and again after `authorize`, then routes the socket. It closes all WebSockets when the plugin is disabled, uninstalled or the child exits. The plugin must validate single-use tickets, Origin, permissions and limits itself.
- `authorize` may reject with `{ ok: false, status, code, message }`. `conn.send/close` send messages asynchronously through the host. The host does not pass browser Cookie or Authorization headers to WebSocket handlers.
- WebSocket upgrades bypass Express `/api` rate limiting, IPS and WAF. Enforce ticket/origin/resource checks in `authorize`/`onOpen`; never allow arbitrary Origins.

### 18.5 Admin plugin API bridge

Admin UI iframes (the Electron `plugin-admin://` scheme or Web `/plugin-admin-ui/{name}/index.html`) have no admin cookie and no preload. On Web, only non-secret static UI files are served at a public path (CSP limits framing to the admin origin); plugin data APIs remain authenticated. The host provides these generic bridges; the plugin must check `req.admin === true` server-side:

- Web admin: `/api/admin/plugins/{name}/proxy/*` requires an admin session + CSRF, forwards the same path and query string to the child, and sets `req.admin = true`, `req.user = { id, username, role: 'admin' }`, and `req.ip`. The regular `/api/plugins/{name}/admin/*` route never asserts `admin`.
- Electron/admin renderer: `api.plugins.adminRequest({ name, method, path, body })` (IPC `plugins:admin-request`), authenticated by the admin session before forwarding.
- Sandboxed admin iframes use the parent-window bridge implemented in `PluginsPage.tsx`:

```js
parent.postMessage({
  type: 'cloudbox:plugin-admin-request', id: 'req-1', plugin: 'my-plugin',
  method: 'POST', path: '/admin/thing', body: { enabled: true },
}, '*');
// The parent verifies event.source === the active iframe window and that the plugin
// matches the active plugin, calls only that plugin's admin API, then replies:
// { type: 'cloudbox:plugin-admin-response', id: 'req-1', ok: true, status: 200, body: {...} }
// Bridge errors: ok: false, status: 502, error: '...'.
```

The parent never forwards arbitrary admin APIs. Never place admin passwords, admin session cookies or tokens in URLs.

### 18.6 External route `Authorization: Bearer`

- For plugins declaring `tokenAuth: true`, the external route accepts both `X-Auth-Token` and `Authorization: Bearer ...` and forwards the latter unchanged. Responses carry `Access-Control-Allow-Origin: *` and allow `x-auth-token, authorization, content-type`. Global `/api` limits, IPS and WAF still run before the external route.
- Regular session plugin routes still strip `Authorization`; it is never used as a CloudBox login credential. `X-Auth-Token` identity resolution remains the plugin's `ctx.ui.resolveToken` responsibility.
