# 安全策略计数、封禁与 IPS 行为

本文档记录 v1.0.7 安全修复后的实际行为，以及尚未修复的 API 泛洪多作用域限制。

## 1. 计数与封禁是三条不同链路

### 普通计数

```text
security_policy_counts
  scope = ip | account | global
  feature = ips / loginFailure / apiFlood / ...
```

`addCount()` 只累加这张表，并检查全局总数：

```text
totalCount = SUM(security_policy_counts.count)
totalCount >= globalBan.threshold
  → onGlobalLimit()
```

Electron 中 `onGlobalLimit` 停止用户 Web，并按 `globalBan.recoveryMinutes` 恢复；headless 当前没有接线，因此只计数、不停止 Web。

**普通计数不会自动生成 IP/账户封禁。**

### 功能封禁

```text
securityPolicy.ban(scope, target, feature, minutes)
```

才会写入 `security_bans`，并汇总该目标当前有效的功能封禁记录值；达到 `ipBan.threshold` / `accountBan.threshold` 后升级为 `global` 封禁。

### 全局封禁上报

只有 IP/账户 `global` 封禁写入后，`countGlobal(scope)` 才会：

```text
globalIpBanCount / globalAccountBanCount
  += global 规则配置的 recordValue
```

## 2. IPS 修复后的行为

### IP 作用域

IPS 命中后：

```text
addCount('ip', ip, 'ips', recordValue)
```

阈值判断使用 `countSince('ip', ip, 'ips')`：

```text
countSince = 当前累计 count - baseline
```

每次写入 IP 全局封禁后，`blockIp()` 会把当前累计值写入 `baseline`；封禁到期后旧计数不会再次立即触发，下一轮从基线重新累计。手动解除 IP 封禁时也会重置 IPS 基线。

默认值：

```text
IPS recordValue = 5
ipBan.threshold = 10
ipBan.minutes = 30
```

即默认每 2 次 IPS 命中触发一次 IP 临时封禁。阈值和时长在“IP 封禁”设置中调整。

### 全局作用域

IPS 放到全局框时，不再被中间件跳过：

```text
addCount('global', 'server', 'ips', recordValue)
```

它会进入 `totalCount`，可能触发 `onGlobalLimit`，但不会写 IP 封禁，也不会增加 `globalIpBanCount`。

## 3. 路径校验

所有用户文件路径统一经过：

```text
src/core/security/safePath.ts
  normalizeRelativePath()
  resolveUserPath()
```

`resolveUserPath()` 使用 `realpath`、`path.relative` 和逐段符号链接检查，确保最终物理路径在用户根目录内。访客链接、分享直链、文件读写、插件预览和静态托管都复用这套校验；静态托管的目录 `index.html` 和 SPA 回退也已改为 `resolveUserPath`，不再直接 `path.join` 后读取。

## 4. WAF 补全

IPS 现在检查：

- `req.url`
- `req.path` 及其 URL 解码一次后的形式
- query / body / User-Agent

新增规则：

- 路径段 `..%2F`、`..%5C`、`%2e%2e`
- 引号包裹的 SQLi 变体，例如 `1' OR '1'='1`
- `;id`、`;whoami`、`|id`、反引号命令链

## 5. API 泛洪行为与未修复的多作用域限制

API 泛洪按窗口统计 `/api` 请求。达到阈值后：

```text
当前请求及本窗口内后续超阈值请求
→ 429 API_FLOOD
→ Retry-After: 剩余秒数
```

同时只记录一次 `apiFlood` 计数和安全事件，不会写 IP 封禁。窗口结束后重新计数。

API 泛洪规则允许放在 `ip`、`account`、`global` 三个作用域，但中间件按固定顺序只取第一个存在的规则：

```text
accountRule ?? ipRule ?? globalRule
```

因此：

- 同时配置账户和 IP：只走账户
- 同时配置 IP 和全局：只走 IP
- 低优先级规则会静默不生效

该优先级问题本次不修，后续版本需要明确“只取一个”还是“多作用域累加”。

## 6. 访客公开信息

访客公开接口不再返回：

```text
ownerUsername
expiresAt
```

只保留 `hasPassword`，避免泄露分享者身份和链接有效期。访客页相应改为通用标题。

## English

### Counting, bans and IPS

- `security_policy_counts` is a cumulative counter table. `totalCount` is the sum of all scopes and is checked against `globalBan.threshold`.
- Ordinary counters never create an IP/account ban by themselves. Only `securityPolicy.ban(scope, target, feature, minutes)` writes `security_bans`.
- `globalIpBanCount` / `globalAccountBanCount` increase only after an IP/account global ban is written and `countGlobal(scope)` runs.

### IPS

- IP scope: `addCount('ip', ip, 'ips', recordValue)`; when `countSince = count - baseline` reaches `ipBan.threshold`, `blockIp()` writes an IP global ban for `ipBan.minutes` (30 by default).
- After a ban, the current count is stored as the new `baseline`, so an expired ban does not immediately re-trigger from old counts. Manually clearing an IP ban also resets the IPS baseline.
- Global scope: IPS is no longer skipped; it counts as `global/server/ips` and contributes to `totalCount`, but never writes an IP ban or increments `globalIpBanCount`.

### API flood

- Counts `/api` requests per window and excludes health, task polling, current-user and Range requests.
- Once the threshold is reached, the threshold request and all later over-threshold requests in that window return `429 API_FLOOD` with `Retry-After`.
- It records one `apiFlood` count/event per window; it does not create an IP ban.
- Multi-scope precedence remains `account > ip > global`. If multiple scopes are configured, lower-priority rules are silently inactive. This limitation is not fixed in this release.

### Path validation and WAF

- User file paths go through `safePath` (`normalizeRelativePath` + `resolveUserPath`) with realpath, root containment and per-segment symlink checks.
- Static hosting directory index and SPA fallback also use `resolveUserPath`.
- IPS inspects `req.url`, `req.path`, the URL-decoded path once, query/body/User-Agent.
- Added signatures for encoded traversal (`..%2F`, `..%5C`, `%2e%2e`), quoted SQLi such as `1' OR '1'='1`, and `;id`, `;whoami`, `|id`, backtick command chains.

### Guest public info

- The public guest endpoint returns only `hasPassword`; it no longer exposes `ownerUsername` or `expiresAt`.
- The guest page uses a generic title instead of the owner name and expiry.
