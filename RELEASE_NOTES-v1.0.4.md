# CloudBox v1.0.4（修订版）

安全修复与 Web 体验修订版本，版本号保持 1.0.4。

## 修复

- **API 泛洪拦截**：窗口内达到阈值后，当前及后续超阈值请求全部返回 `429 API_FLOOD`，并带 `Retry-After`；每个中间件实例独立计数窗口。
- **IPS IP 封禁**：IP 作用域的 IPS 命中计数达到 `ipBan.threshold` 后，写入 IP 全局封禁；默认 30 分钟，可在安全策略中调整。
- **IPS 全局作用域**：IPS 放到全局框不再被中间件跳过；按 `global/server/ips` 计数，参与全局总计数，但不写 IP 封禁。
- **IPS 计数基线**：封禁成功后记录 `baseline`，封禁到期后旧计数不会立即再次触发；手动解除 IP 封禁也会重置 IPS 基线。
- **路径校验**：静态托管的目录 `index.html` 与 SPA 回退改为 `resolveUserPath`，使用 realpath、根目录相对校验和逐段符号链接检查。访客、分享、文件接口继续统一走 `safePath`。
- **WAF 补全**：
  - 检测 `req.path` 及 URL 解码一次后的路径段，覆盖 `..%2F`、`..%5C`、`%2e%2e`
  - 增加引号包裹 SQLi 变体，例如 `1' OR '1'='1`
  - 增加 `;id`、`;whoami`、`|id`、反引号命令链
- **访客信息精简**：公开访客接口不再返回 `ownerUsername`、`expiresAt`，只保留 `hasPassword`；访客页改为通用标题。
- **当前计数弹窗**：后台轮询不再反复切换 loading 状态，消除“当前计数”窗口闪动。
- **用户 Web 头部**：网址托管图标移动到铃铛和用户标识之间。
- **语言设置**：语言下拉从头部移入用户设置，并与头像并列；修复切回中文后部分设置文案和托管悬浮提示仍为英文的问题。
- **用户设置弹窗**：移除右下角“关闭”按钮，保留右上角 X。

## 已知限制

- API 泛洪同时配置多个作用域时，仍按 `account > ip > global` 只取一个，低优先级规则静默不生效。
- API 泛洪只做窗口内 429 拦截，不写 IP 封禁。
- headless 的 `onGlobalLimit` 仍未接线，全局总计数达到阈值不会关闭用户 Web。

## 产物

- GUI 安装版：`CloudBox-Setup-1.0.4-x64.exe`
- 便携版：`CloudBox-Portable-1.0.4-x64.exe`
- 服务器版：`CloudBox-Server-1.0.4-x64.exe`
- 服务器便携版：`CloudBox-Server-Portable-1.0.4-x64.zip`
- 文档：`CloudBox-1.0.4-docs.zip`

## English

Security and Web UX revision; the version stays 1.0.4.

### Fixes

- **API flood blocking**: once the window threshold is reached, the threshold request and every later over-threshold request return `429 API_FLOOD` with `Retry-After`. Buckets are isolated per middleware instance.
- **IPS IP ban**: IP-scope IPS counts now create an IP-wide temporary ban when `ipBan.threshold` is reached (30 minutes by default, configurable).
- **IPS global scope**: IPS in the global scope is no longer skipped; it counts as `global/server/ips`, feeds the global total, and never creates an IP ban.
- **IPS count baseline**: a successful ban records a `baseline`, so expired bans do not immediately re-trigger from old counts; manually clearing an IP ban also resets the IPS baseline.
- **Path validation**: static hosting directory index and SPA fallback now use `resolveUserPath` (realpath + root containment + symlink checks). Guest, share and file APIs continue to use `safePath`.
- **WAF coverage**: URL-decoded path inspection (`..%2F`, `..%5C`, `%2e%2e`), quoted SQLi variants such as `1' OR '1'='1`, and `;id` / `;whoami` / `|id` / backtick command chains.
- **Guest privacy**: public guest info no longer exposes `ownerUsername` or `expiresAt`; only `hasPassword` is returned.
- **Current counts dialog**: background polling no longer toggles the loading state, removing the flicker.
- **User Web header**: hosting icon moved between the bell and the user identity.
- **Language setting**: moved from the header into user settings next to the avatar; fixed stale English text and hosting tooltips after switching back to Chinese.
- **User settings dialog**: removed the bottom-right Close button; the top-right X remains.

### Known limitations

- API flood still selects only one scope in the order `account > ip > global`; lower-priority rules are inactive.
- API flood returns 429 only for the current window; it does not create an IP ban.
- Headless `onGlobalLimit` is still not wired; global total counts do not stop user Web.
