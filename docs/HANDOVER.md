# CloudBox 开发与交接指南

> 适用版本：v1.0.9  
> 目标读者：后续接手开发、构建、发布和排障的维护者

## 1. 项目形态

CloudBox v1.0.9 有两种运行形态，共用同一套 `core/services` 和 SQLite：

```text
Electron GUI
├── Electron 主进程
├── preload / IPC
├── 用户 Web
└── 不启动管理员 Web

Headless / Web Admin
├── src/server-entry 单 Node 进程
├── admin Express :1250
├── 用户 Web（由 server.online 控制）
└── frpc（可选）
```

关键边界：

- Electron 不启动 1250。
- 管理 Web 固定 1250，不能作为 frp localPort。
- 管理 Web 默认仅内网访问，且没有内置 HTTPS。
- 管理 Session 固定 4 小时，独立于用户 Session。
- 用户 Web 与管理 Web 的 Cookie、CSRF、CSP 分离。

## 2. 目录结构

```text
src/
├── core/           领域模型、SQLite、服务、迁移
├── server/         用户 Web Express
├── admin-server/   管理 Web Express、路由、中间件
├── server-entry/   headless 启动、初始化 token、服务控制、更新
├── main/           Electron 主进程、IPC、窗口、CA、frp、更新
├── preload/        contextBridge
├── shared/         IPC 类型、语言包、共享常量
admin/              管理前端（GUI/Web 共用）
web/                用户前端
resources/          图标、二进制、卸载 helper
installer/          Inno Setup + WinSW
scripts/            构建、E2E、打包、staging、NSIS patch
tests/              单元/集成/E2E
docs/               配置、架构、插件、审计、交接
```

## 3. 数据目录

| 形态 | 默认目录 |
|---|---|
| Electron | `%APPDATA%\cloudbox` |
| Headless / Server | `%PROGRAMDATA%\CloudBox` |

自定义路径配置文件：

```text
GUI:    %APPDATA%\cloudbox\cloudbox-paths.json
Server: %PROGRAMDATA%\CloudBox\cloudbox-paths.json
```

字段：

```json
{
  "dataDir": "...",
  "storageDir": "...",
  "pluginsDir": "..."
}
```

修改后的实际数据目录不一定在默认路径下。卸载器会读取该文件，只有明确选择删除数据或使用 `/DELETEAPPDATA` 时才删除自定义目录。

## 4. 构建与测试

```bash
npm install
npm run typecheck
npm test
npm run build:web
npm run build:admin
npm run build:headless
npm run build:desktop
```

桌面安装包：

```bash
npm run dist:win
```

Server 安装包：

```powershell
powershell -ExecutionPolicy Bypass -File installer\build-server.ps1
```

Server 构建流程：

```text
build:web → build:admin → build:headless（含 migrations）
→ scripts/prepare-server-stage.mjs
→ npm prune --omit=dev
→ Inno Setup 编译
```

注意：`dist/headless` 必须包含 `dist/headless/migrations`。缺少时 Server 启动会报迁移目录不存在。

## 5. 自动更新

代码：

```text
src/core/services/updateService.ts
src/core/services/updateManager.ts
src/main/updateInstaller.ts
src/server-entry/updateInstaller.ts
admin/src/components/UpdateDialog.tsx
```

流程：

```text
GitHub Release API
→ 选择 CloudBox-Setup / CloudBox-Server
→ 下载到临时目录（进度）
→ 大小 + SHA-256 digest 校验
→ 自动静默安装
→ GUI 重启 / Server 服务重启
```

当前状态：

- 下载、进度、SHA 校验和状态机有自动化测试。
- **真实旧版本→新版本的端到端安装/重启尚未验证。**
- 发布说明和 README 必须保留此限制，不能写成“已验证自动更新”。

## 6. 卸载

### 交互

- Electron NSIS：提示是否删除用户数据。
- Server Inno：提示是否删除用户数据。

### Server CLI

```powershell
# 保留数据
unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART

# 删除默认和 cloudbox-paths.json 中的自定义数据目录
unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DELETEAPPDATA
```

### 自定义路径删除 helper

```text
resources/uninstall-cleanup.ps1
```

安全规则：

- 拒绝磁盘根目录。
- 拒绝 Windows / Program Files / ProgramData / AppData / UserProfile / 安装目录。
- 拒绝默认路径的祖先目录。
- 删除前停止 CloudBox 服务。
- 默认路径兜底清理。

## 6.1 离线下载、DDNS 与任务队列

### 离线下载

- `DownloaderService` 托管 `resources/bin/aria2c.exe`，JSON-RPC 仅监听 `127.0.0.1`。
- HTTP/FTP/BT/magnet 统一走 aria2；BT metadata 完成后必须跟随 `followedBy` GID。
- 任务持久化在 `TaskService`，重启结束任务但不自动续传。
- 超时设置：整体下载、RPC、BT metadata、peers；暂停时间不计入整体/metadata。
- 下载临时目录为 `<tempDir>/downloads/<12位任务ID>`；完成后 rename 到最终路径并删除临时目录，旧 `.cloudbox-downloads` 在启动时清理，避免 Windows MAX_PATH。
- 下载临时目录、上传 `.part`、更新包和辅助进程清理见 `docs/CLEANUP_MECHANISMS.md`、`docs/RUNTIME_PROCESS_CLEANUP.md`。

### DDNS

- `DdnsService` 托管 `resources/bin/ddns-go.exe`，WebUI 只监听随机 `127.0.0.1` 端口。
- 支持阿里云、腾讯云、Cloudflare、华为云；凭证加密保存，运行时生成 `data/config/ddns-go.yaml`（0600）。
- 异常退出指数退避自动重启，最多连续 5 次；手动停止不重启。
- Admin 原生接口在 `/api/admin/ddns/*`；`/api/admin/ddns/engine/*` 经 `requireAdmin` 代理。
- `ddns.syncWithServer` 开启后随用户 Web 在线状态启停。
- 花生壳未接入：ddns-go v6.18.2 无原生 provider。

### 静态托管与地址

- 分享、访客、静态托管使用独立的基础地址/模式。
- 静态托管自动模式可填 `network.baseDomain`；前端中间件把 `<用户名>.<domain>` 重写到 `/host/<用户名>/`。
- 空 `baseDomain` 保持旧路径；HTTPS 需要泛域名证书，私有 CA 场景会尝试自动签发。

## 6.2 外观、主题与窗口透明度开发约定

新增页面、窗口、弹窗、浮层或任何界面区域前，先阅读 **[外观系统开发规范](APPEARANCE_GUIDE.md)**。必须遵守：

- **主题色**：强调色统一使用 `indigo-*` 类（`bg-indigo-600` / `bg-indigo-500` / `text-indigo-*` / `accent-indigo-500` 等）。开关开启态统一 `bg-indigo-500`，不要硬编码 `bg-emerald-500`；绿色仅用于运行中/在线/成功等语义状态徽标。
- **一级窗口不透明度** `opacity`：
  - 管理端：表面由 `html.admin-surface-opacity` 下的 `bg-neutral-950/900` 系列类混色实现，不使用 `#root` 整体 `opacity`。
  - 用户 Web：由 `#root { opacity: var(--user-ui-opacity) }` 整体控制，新增主界面内容不要覆写 `#root` 的 `opacity`。但有背景图和 UI 底色时，`html.user-has-background[data-user-ui-color] #root > div:first-child` 必须保持透明，否则 UI 底色规则会盖住背景图。
- **二级及以上窗口不透明度** `opacitySecondary`：
  - 管理端：外层必须加 `admin-secondary-surface`，遮罩加 `admin-backdrop`，并在 `#root` 内渲染；优先复用 `Modal` / `ConfirmDialog`。
  - 用户 Web：必须 `createPortal(..., document.body)` 渲染到 `#root` 外，外层加 `user-secondary-surface`；文字、按钮、输入框不要再加 opacity；大段预览内容放在内部不透明载体中。
  - 一级/二级不透明度互不叠加，只有窗口表面背景透明，文字和控件保持不透明。
- **主题色分深/浅**：前端使用 `accentColorDark` / `accentColorLight`；`accentColor` 仅作旧版兼容别名，新代码不要使用。自动取色通过 `src/shared/appearancePalette.ts` 的 Vibrant 算法，并分别回退到对应模式的手动颜色。
- **自动取色防闪**：前端按背景素材缓存 Vibrant 取色结果，并在应用外观时预取深/浅两套背景的取色。主题切换优先同步使用缓存，取色结果未就绪时保留当前自动色，避免闪现手动色或默认色；不要移除该缓存与 `accentAutoApplied` / `uiColorAutoApplied` 守卫。
- **渐变对应色**：所有渐变共用一个 `gradients` 设置（`auto`、`colorDark`、`colorLight`）。手动颜色统一覆盖头像、容量条（仅不限量渐变条）、用户 Web 登录页、管理端初始化页与用户 Web 登录后主页；留空时各目标回退自己的 v1.0.9 默认色。自动模式在解析出主题色后的同一路径里调用 `deriveGradientColor`，按当前模式主题色在 OKLCH 中派生一个统一的深/浅对应色；它不能另起缓存或绕过 `accentAutoApplied` / generation 守卫。手动/自动值写入 `--admin-gradient-color` / `--user-gradient-color`，空值移除变量并回退各目标的 CSS 默认色。只有不限量容量条使用渐变；有限额容量条使用纯色（正常占用跟随主题色，≥70%/≥90% 为琥珀/玫红警示纯色）。用户 Web 登录后主页用 `.user-home-gradient`，有自定义背景图时让位背景图。主题色自动取色开关保持在原位置；UI 底色的自动取色开关文案为“OKLCH 感知均匀自动取色”。
- **UI 底色**：`uiColorDark` / `uiColorLight` / `uiColorAuto`；管理端和用户 Web 都同时覆盖 `body`/空白画布与 `#root` 内既有表面类，背景图未加载完成时先显示手动回退色或默认色，取色完成后再切换为自动派生色。自动取色使用 `appearancePalette.ts` 的 OKLCH 感知均匀模型（深色 `L≈0.245`、`C` 0.008–0.020；浅色 `L≈0.972`、`C` 0.002–0.006），目标色相使用清理后的主题色相且不再做 ±24° 偏移，避免低彩度底色出现偏褐/偏橄榄的脏色；不要退回 HSL 近似。默认视觉已恢复 v1.0.9：深色底板 `#020617`、面板 `#0f172a`，但组件仍使用 `neutral-*` token，由两端 `@theme` 映射到 slate 色值。新表面优先复用现有 `bg-neutral-950/900`（管理端）和 `bg-white` / `bg-slate-50` / `dark:bg-neutral-900`（用户 Web `#root` 内）类；不要另造硬编码背景色。用户 Web 二级窗口最外层通过 `user-secondary-surface` 跟随底色；文件预览内层用 `user-preview-surface` / `user-preview-media-surface` / `user-preview-surface-inset` 显式跟随 `--user-base-*` 并保持不透明。账户设置等门户对话框的字段用 `user-dialog-field`、示例代码用 `user-dialog-code`，按二级窗口不透明度跟随 UI 底色。
- **背景与蒙版**：背景图与蒙版位于 `#admin-personalization-bg-layer` / `#user-personalization-bg-layer` 固定定位层内（`position: fixed; inset: 0; overflow: hidden`，层至少为页面最小窗口尺寸；用户 Web 有 `min-height` 约束）。常规内容滚动时背景固定不动；仅当浏览器窗口小于最小页面尺寸而需要滚动查看页面时，两端各自的 `lib/backgroundLayerViewport.ts` 才按显示最小窗口所需的滚动偏移平移整层，背景图和蒙版随页面平移但不按整页内容高度/宽度拉伸。背景图使用 `*-personalization-bg` 与 `*-personalization-bg-next` 两个槽位双缓冲：必须先完整预加载并 `decode()` 新图，再在同一同步步骤中显示新槽位并隐藏旧槽位；旧图在加载期间始终保持可见，不能出现两张图都隐藏的空帧。素材 URL 带版本号并使用 immutable 缓存。新增全屏容器不要用不透明底色盖住它们；模糊作用在两段背景图元素本身并被背景层裁剪。
- **启动加载界面**：唯一启动加载页是 `index.html` 的静态 `#appearance-loader`，不要恢复 React 的旧“正在连接 CloudBox…”或“正在初始化管理控制台…”兜底页。首帧默认底色为深色 `#0a0a0a`、浅色 `#f8fafc`，由本地主题偏好决定；`appearance-boot` 期间用 `:where()` 低优先级规则固定底层默认色，不能压过取得配置后的 UI 底色规则。30 秒定时器仅在 `#root` 已有实际界面时释放遮罩。
- **插件外观写入**：`ctx.appearance` 的读取不需要 Scope；写入（`update/importAsset/removeAsset/applyPreset/reset`）需要 manifest 声明并由管理员授予 `appearance.write`。宿主方法在 `src/core/container.ts`，RPC 白名单在 `src/core/services/pluginService.ts`，子进程透传在 `src/plugin-runtime/child.cjs`，最终复用 `AdminPersonalizationService` 的校验、素材处理与 `appearance.changed` 广播；插件写入审计动作为 `plugin.personalization.*`。新增外观字段时同步更新这些入口与 `docs/PLUGIN_API.md`。
- **蒙版颜色**：跟随 UI 底色，管理端取 `--admin-surface-950`，用户 Web 取 `--user-base-950`；不要再新增独立的蒙版颜色设置，否则会与手动/自动 UI 底色脱节。用户 Web 开启 UI 底色时，`html.user-has-background[data-user-ui-color] #root > div:first-child` 必须重新置透明，否则 UI 底色规则会覆盖 `user-has-background` 的透明规则，导致蒙版透明时背景仍被挡住。
- **总开关与恢复默认**：个性化总开关位于“个性化设置”标题行；底部“恢复默认”带确认，会清除颜色、渐变对应色、不透明度、蒙版、背景与字体。
- **新增外观字段**：按规范文档第 8 节逐项更新 shared types、settings 默认值、service 的 get/getPublic/update/reset/applyPreset、HTTP/IPC schema、两端 apply 逻辑、面板、preset、插件文档与测试。
- **构建/验证**：改前端后至少运行 `npm run typecheck`、`npm run typecheck:web`、`npm test`、`npm run build:admin`、`npm run build:web`，并在深/浅主题下验证一级/二级不透明度、主题色、UI 底色、背景与蒙版。

## 7. 安全不变量

修改代码时不要破坏：

- `safePath` 文件路径边界。
- 管理 Web 独立 `admin_sessions` + `admin_sid` / `admin_csrf`。
- 登录 CSRF。
- 管理员 Session 4 小时。
- 管理员 Web 1250 不映射 frp。
- 用户 Web 与管理 Web 的 Cookie/CSP/CSRF 隔离。
- 审计写入不触发额外邮件事件。
- 设置默认值、迁移版本、密码策略、Cookie 属性不要静默改变。

## 8. 已知限制

- 管理 Web 没有内置 HTTPS，默认只适合内网。
- 无管理员登录失败锁定 / TOTP（产品决策）。
- 自动更新真实安装未验证。
- Desktop NSIS 的卸载询问依赖 `scripts/patch-nsis-uninstaller.mjs` 注入；不要删除该步骤。
- Inno staging 使用短临时路径，避免 Windows 长路径导致 Inno 失败。
- 存量 Settings/Network/Files 等页面仍有硬编码文案，见 `docs/AUDIT-v1.0.3.md`。

## 9. 发布流程

1. `npm run typecheck`
2. `npm test`
3. `npm run build:web`
4. `npm run build:admin`
5. `npm run build:headless`
6. `npm run dist:win`
7. `installer\build-server.ps1`
8. 复制 exe + blockmap + latest.yml + SHA256SUMS 到发布目录
9. 更新 `docs` / Release notes
10. 用户确认后再 push / release

不要在上传前重新生成未测试的 assets。

## 10. 排障

### Server 服务启动即停止

查看：

```text
%PROGRAMDATA%\CloudBox\logs\CloudBoxService.err.log
```

常见原因：

- `dist/headless/migrations` 缺失。
- 端口 1250 被占用。
- 数据目录权限不足。
- native 模块版本不匹配。

### 覆盖安装文件被占用

Inno `PrepareToInstall` 会停止 CloudBox 服务；如果手工覆盖，先：

```powershell
Stop-Service CloudBox
```

### NSIS 卸载不弹窗

确认 `package.json` 的 `dist:win` 包含：

```text
node scripts/patch-nsis-uninstaller.mjs
```

并清理：

```text
release\win-unpacked
release\CloudBox-Setup-*-__uninstaller.exe
```

后重新打包。

### Inno 报“系统找不到指定的路径”

检查 staging 是否位于短路径 `%TEMP%\CloudBoxStage`，并确认 Inno 通过 `/DStageDir=...` 使用它。

---

# English

## CloudBox Development and Handover Guide

> Applies to version: v1.0.9  
> Intended audience: maintainers who will take over development, builds, releases, and troubleshooting

### 1. Project Forms

CloudBox v1.0.9 has two runtime forms, which share the same `core/services` and SQLite:

```text
Electron GUI
├── Electron main process
├── preload / IPC
├── User web
└── Does not start admin web

Headless / Web Admin
├── src/server-entry single Node process
├── admin Express :1250
├── User web (controlled by server.online)
└── frpc (optional)
```

Key boundaries:

- Electron does not start 1250.
- The admin Web is fixed at 1250 and cannot be used as the frp localPort.
- The admin Web is intranet-only by default and has no built-in HTTPS.
- The admin Session is fixed at 4 hours and is independent of the user Session.
- Cookies, CSRF, and CSP are separated between the user Web and the admin Web.

### 2. Directory Structure

```text
src/
├── core/           domain models, SQLite, services, migrations
├── server/         user web Express
├── admin-server/   admin web Express, routes, middleware
├── server-entry/   headless startup, init token, service control, updates
├── main/           Electron main process, IPC, windows, CA, frp, updates
├── preload/        contextBridge
├── shared/         IPC types, locales, shared constants
admin/              admin frontend (shared by GUI/Web)
web/                user frontend
resources/          icons, binaries, uninstall helper
installer/          Inno Setup + WinSW
scripts/            build, E2E, packaging, staging, NSIS patch
tests/              unit/integration/E2E
docs/               configuration, architecture, plugins, audit, handover
```

### 3. Data Directories

| Form | Default directory |
|---|---|
| Electron | `%APPDATA%\cloudbox` |
| Headless / Server | `%PROGRAMDATA%\CloudBox` |

Custom path configuration file:

```text
GUI:    %APPDATA%\cloudbox\cloudbox-paths.json
Server: %PROGRAMDATA%\CloudBox\cloudbox-paths.json
```

Fields:

```json
{
  "dataDir": "...",
  "storageDir": "...",
  "pluginsDir": "..."
}
```

The actual data directory after modification is not necessarily under the default path. The uninstaller reads this file, and deletes a custom directory only when the user explicitly chooses to delete data or uses `/DELETEAPPDATA`.

### 4. Build and Test

```bash
npm install
npm run typecheck
npm test
npm run build:web
npm run build:admin
npm run build:headless
npm run build:desktop
```

Desktop installer:

```bash
npm run dist:win
```

Server installer:

```powershell
powershell -ExecutionPolicy Bypass -File installer\build-server.ps1
```

Server build flow:

```text
build:web → build:admin → build:headless (including migrations)
→ scripts/prepare-server-stage.mjs
→ npm prune --omit=dev
→ Inno Setup compile
```

Note: `dist/headless` must contain `dist/headless/migrations`. If it is missing, Server startup reports that the migrations directory does not exist.

### 5. Auto-Update

Code:

```text
src/core/services/updateService.ts
src/core/services/updateManager.ts
src/main/updateInstaller.ts
src/server-entry/updateInstaller.ts
admin/src/components/UpdateDialog.tsx
```

Flow:

```text
GitHub Release API
→ select CloudBox-Setup / CloudBox-Server
→ download to temp directory (progress)
→ size + SHA-256 digest verification
→ automatic silent install
→ GUI restart / Server service restart
```

Current status:

- Download, progress, SHA verification, and the state machine have automated tests.
- **End-to-end installation/restart from a real old version to a new version has not yet been verified.**
- Release notes and the README must retain this limitation and must not claim that auto-update is "verified".

### 6. Uninstall

#### Interaction

- Electron NSIS: prompts whether to delete user data.
- Server Inno: prompts whether to delete user data.

#### Server CLI

```powershell
# Keep data
unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART

# Delete defaults and custom data paths recorded in cloudbox-paths.json
unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DELETEAPPDATA
```

#### Custom-path Deletion Helper

```text
resources/uninstall-cleanup.ps1
```

Safety rules:

- Refuses disk root directories.
- Refuses Windows / Program Files / ProgramData / AppData / UserProfile / the install directory.
- Refuses ancestor directories of the default path.
- Stops the CloudBox service before deletion.
- Performs fallback cleanup of the default path.

### 6.1 Offline downloads, DDNS and task queue

#### Offline downloads

- `DownloaderService` manages `resources/bin/aria2c.exe`; JSON-RPC listens only on `127.0.0.1`.
- HTTP/FTP/BT/magnet use aria2; after BT metadata, follow the `followedBy` GID.
- Tasks persist in `TaskService`; restart ends tasks without auto-resume.
- Timeouts cover overall download, RPC, BT metadata and peers; paused time is excluded from overall/metadata timers.
- Download temp lives at `<tempDir>/downloads/<12-char task id>`; completed files are renamed to the final path and the temp dir is removed. Legacy `.cloudbox-downloads` is cleaned at startup to avoid Windows MAX_PATH failures.
- Cleanup rules are in `docs/CLEANUP_MECHANISMS.md` and `docs/RUNTIME_PROCESS_CLEANUP.md`.

#### DDNS

- `DdnsService` manages `resources/bin/ddns-go.exe`; its WebUI binds only to a random `127.0.0.1` port.
- Providers: Aliyun, Tencent Cloud, Cloudflare, Huawei Cloud. Credentials are encrypted; `data/config/ddns-go.yaml` is generated at runtime with 0600 permissions.
- Unexpected exits restart with exponential backoff, max 5 consecutive attempts; manual stop does not restart.
- Native admin APIs are under `/api/admin/ddns/*`; `/api/admin/ddns/engine/*` is admin-authenticated.
- `ddns.syncWithServer` follows the user Web online state.
- Oray/花生壳 is not integrated: ddns-go v6.18.2 has no native provider.

#### Static hosting and addressing

- Share, guest and static hosting use independent base URLs/modes.
- Static hosting auto mode accepts `network.baseDomain`; an early middleware rewrites `<username>.<domain>` to `/host/<username>/`.
- Empty `baseDomain` keeps the old path. HTTPS requires a wildcard certificate; private CA + HTTPS attempts automatic issuance.

### 6.2 Appearance, theme and window opacity conventions

Read the **[Appearance System Development Guide](APPEARANCE_GUIDE.md)** before adding pages, windows, dialogs, overlays or any new UI region. Key rules:

- **Accent colour**: use `indigo-*` classes (`bg-indigo-600`, `bg-indigo-500`, `text-indigo-*`, `accent-indigo-500`). Every switch-on state uses `bg-indigo-500`; never hard-code `bg-emerald-500` for controls. Green is reserved for running/online/success status badges.
- **Primary-window opacity** (`opacity`):
  - Admin: implemented by mixing `bg-neutral-950/900` surfaces under `html.admin-surface-opacity`; do not apply `opacity` to `#root`.
  - User Web: `#root { opacity: var(--user-ui-opacity) }`; do not override it in new primary content. With both a background image and UI base colour, `html.user-has-background[data-user-ui-color] #root > div:first-child` must remain transparent so the UI-base rule does not cover the background.
- **Secondary-and-above opacity** (`opacitySecondary`):
  - Admin: add `admin-secondary-surface` to the outer window, add `admin-backdrop` to the overlay, and render inside `#root`; prefer `Modal` / `ConfirmDialog`.
  - User Web: render outside `#root` with `createPortal(..., document.body)`, add `user-secondary-surface` to the outer window, never add opacity to text/buttons/inputs, and put large preview content in opaque inner carriers.
  - Primary and secondary opacity never stack; only surface backgrounds are translucent while text/controls stay opaque.
- **Per-theme accents**: new frontend code uses `accentColorDark` / `accentColorLight`; `accentColor` is a legacy alias only. Automatic colours come from the Vibrant algorithm in `src/shared/appearancePalette.ts`, with per-theme manual fallbacks.
- **Gradient counterpart colour**: all built-in gradients share one `gradients` setting (`auto`, `colorDark`, `colorLight`). A manual value overrides the avatars, quota bar (unlimited-gradient bar only), user Web login, admin setup and user Web post-login home together; empty values fall back to each target's own v1.0.9 default. In auto mode, `deriveGradientColor` runs in the same accent-resolution path and derives one shared OKLCH hue-shifted, chroma-reduced counterpart per mode from the effective accent. Do not create a separate cache or bypass the `accentAutoApplied` / generation guards. Manual/resolved colours are written to `--admin-gradient-color` / `--user-gradient-color`; empty values remove the property and fall back to each target's CSS default. Only the unlimited quota bar uses the gradient; finite quota bars use solid colours (the theme accent normally, amber/rose warning solid colours at ≥70%/≥90%). The user Web post-login home uses `.user-home-gradient` and yields to a custom background image. Keep the theme auto-color switch in its original position; the UI-base auto switch label is “OKLCH 感知均匀自动取色”.
- **UI base colour**: `uiColorDark` / `uiColorLight` / `uiColorAuto`. Both admin and user Web apply it to `body`/blank canvas and the existing surface utilities (`bg-neutral-950/900` in admin; `bg-white` / `bg-slate-50` / `dark:bg-neutral-900` inside user `#root`). Automatic mode uses the perceptually uniform OKLCH model in `appearancePalette.ts` (`L≈0.245`, `C` 0.008–0.020 for dark; `L≈0.972`, `C` 0.002–0.006 for light). The target hue comes from the cleaned accent hue with no ±24° shift; shifting hue at such low chroma turns purple into muddy brown and green into olive. At these very low chroma levels, 8-bit sRGB quantization can move the measured hue a few degrees from the target. Do not revert to the old HSL approximation. The default visuals are restored to v1.0.9: dark base `#020617`, panels `#0f172a`; components still use `neutral-*` tokens, mapped to slate values through `@theme` in both frontends. While a background image is loading, the manual fallback or default colour shows first; it switches to the derived automatic colour once extraction finishes. Do not introduce hard-coded backgrounds. User Web secondary windows get the base colour on `user-secondary-surface`; file preview inner surfaces use `user-preview-surface` / `user-preview-media-surface` / `user-preview-surface-inset` to follow `--user-base-*` while remaining opaque.
- **Background and mask**: the background image and mask live inside the fixed `#admin-personalization-bg-layer` / `#user-personalization-bg-layer` wrapper (`position: fixed; inset: 0; overflow: hidden`, sized at least to the minimum app window; user Web has a `min-height` constraint). Normal content scrolling leaves them fixed to the viewport. Only when the browser is smaller than the minimum page size does each frontend's `lib/backgroundLayerViewport.ts` translate the whole layer by the scroll offset needed to reveal that minimum window, so the background and mask pan with the page without stretching to the full content height/width. Backgrounds use two slots, `*-personalization-bg` and `*-personalization-bg-next`, as a double buffer: fully preload and `decode()` the new image, then reveal the new slot and hide the old slot in the same synchronous step. The old image must stay visible while loading so there is never a frame with both images hidden. Versioned asset URLs use immutable caching. Do not cover them with an opaque full-screen wrapper; blur is applied to the background image elements and clipped by the wrapper.
- **Mask colour**: derive it from the UI base so it follows manual and automatic base changes — `--admin-surface-950` in admin and `--user-base-950` in user Web. Do not reintroduce a separate mask-colour setting. When user Web has `[data-user-ui-color]`, `html.user-has-background[data-user-ui-color] #root > div:first-child` must force transparency; otherwise the higher-specificity UI-base rule hides the background image even when the mask opacity is zero.
- **Master switch and reset**: the personalization master switch lives in the section header; the bottom “Restore defaults” action is confirmed and clears colours, gradient partners, opacity, mask, backgrounds and fonts.
- **New appearance fields**: follow section 8 of the guide to update shared types, settings defaults, service get/getPublic/update/reset/applyPreset, HTTP/IPC schemas, both apply layers, the panel, preset, plugin docs and tests.
- **Plugin appearance writes**: `ctx.appearance.get()` needs no scope; `update/importAsset/removeAsset/applyPreset/reset` require the manifest-declared, administrator-granted `appearance.write` scope. Host methods are implemented in `src/core/container.ts`, the RPC whitelist is in `src/core/services/pluginService.ts`, the child bridge is in `src/plugin-runtime/child.cjs`, and each write reuses `AdminPersonalizationService` validation, asset handling and `appearance.changed` broadcasts. Plugin writes are audited as `plugin.personalization.*`. Update all of these plus `docs/PLUGIN_API.md` when adding fields.
- **Verification**: run `npm run typecheck`, `npm run typecheck:web`, `npm test`, `npm run build:admin`, `npm run build:web`, then verify primary/secondary opacity, accent colours, UI base, background and mask in both themes.

### 7. Security Invariants

Do not break the following when modifying code:

- The `safePath` file path boundary.
- The admin Web's independent `admin_sessions` + `admin_sid` / `admin_csrf`.
- Login CSRF.
- The 4-hour admin Session.
- Admin Web 1250 is not mapped through frp.
- Cookie/CSP/CSRF isolation between the user Web and the admin Web.
- Audit writes do not trigger extra email events.
- Do not silently change settings defaults, migration versions, password policy, or Cookie attributes.

### 8. Known Limitations

- The admin Web has no built-in HTTPS and is suitable for intranet use only by default.
- No admin login failure lockout / TOTP (product decision).
- Real-world auto-update installation is not verified.
- The Desktop NSIS uninstall prompt depends on injection by `scripts/patch-nsis-uninstaller.mjs`; do not remove that step.
- Inno staging uses a short temporary path to avoid Inno failures caused by Windows long paths.
- Existing pages such as Settings/Network/Files still contain hardcoded text; see `docs/AUDIT-v1.0.3.md`.

### 9. Release Process

1. `npm run typecheck`
2. `npm test`
3. `npm run build:web`
4. `npm run build:admin`
5. `npm run build:headless`
6. `npm run dist:win`
7. `installer\build-server.ps1`
8. Copy the exe + blockmap + latest.yml + SHA256SUMS to the release directory
9. Update `docs` / Release notes
10. Push / release only after user confirmation

Do not regenerate untested assets before uploading.

### 10. Troubleshooting

#### Server Service Stops Immediately After Starting

Check:

```text
%PROGRAMDATA%\CloudBox\logs\CloudBoxService.err.log
```

Common causes:

- `dist/headless/migrations` is missing.
- Port 1250 is in use.
- Insufficient permissions on the data directory.
- Native module version mismatch.

#### Files in Use During Overwrite Installation

Inno `PrepareToInstall` stops the CloudBox service; if overwriting manually, first run:

```powershell
Stop-Service CloudBox
```

#### NSIS Uninstall Shows No Prompt

Confirm that `dist:win` in `package.json` includes:

```text
node scripts/patch-nsis-uninstaller.mjs
```

And after cleaning up:

```text
release\win-unpacked
release\CloudBox-Setup-*-__uninstaller.exe
```

repackage.

#### Inno Reports "The System Cannot Find the Path Specified"

Check whether staging is located at the short path `%TEMP%\CloudBoxStage`, and confirm that Inno uses it via `/DStageDir=...`.
