# CloudBox v1.0.4

安全修复版本。

## 修复

- **IPS IP 封禁**：IP 作用域的 IPS 命中计数达到 `ipBan.threshold` 后，写入 IP 全局封禁；默认 30 分钟，可在安全策略中调整。
- **IPS 全局作用域**：IPS 放到全局框不再被中间件跳过；按 `global/server/ips` 计数，参与全局总计数，但不写 IP 封禁。
- **路径校验**：静态托管的目录 `index.html` 与 SPA 回退改为 `resolveUserPath`，使用 realpath、根目录相对校验和逐段符号链接检查。访客、分享、文件接口继续统一走 `safePath`。
- **WAF 补全**：
  - 检测 `req.path` 及 URL 解码一次后的路径段，覆盖 `..%2F`、`..%5C`、`%2e%2e`
  - 增加引号包裹 SQLi 变体，例如 `1' OR '1'='1`
  - 增加 `;id`、`;whoami`、`|id`、反引号命令链
- **访客信息精简**：公开访客接口不再返回 `ownerUsername`、`expiresAt`，只保留 `hasPassword`；访客页改为通用标题。

## 已知限制（本次不修）

- API 泛洪同时配置多个作用域时，按 `account > ip > global` 只取一个，低优先级规则静默不生效。
- API 泛洪本身只计数，不自动封禁。
- headless 的 `onGlobalLimit` 仍未接线，全局总计数达到阈值不会关闭用户 Web。

## 产物

- GUI 安装版：`CloudBox-Setup-1.0.4-x64.exe`
- 便携版：`CloudBox-Portable-1.0.4-x64.exe`
- 服务器版：`CloudBox-Server-1.0.4-x64.exe`
- 服务器便携版：`CloudBox-Server-Portable-1.0.4-x64.zip`
- 文档：`docs/SECURITY_COUNT_RULES.md`

## English

Security fixes in v1.0.4:

- IPS now creates an IP-wide temporary ban when its IP-scope count reaches `ipBan.threshold`.
- IPS in the global scope is no longer skipped; it counts toward the global total but never creates an IP ban.
- Static hosting index/SPA fallback now goes through `resolveUserPath` (realpath + root containment + symlink checks).
- WAF now inspects the URL-decoded path, quoted SQLi variants, and `;` / `|` / backtick command chains.
- Public guest info no longer exposes `ownerUsername` or `expiresAt`.

Known limitation: API flood uses only one scope in the order `account > ip > global`; lower-priority rules are inactive. It is count-only, not a ban feature.
