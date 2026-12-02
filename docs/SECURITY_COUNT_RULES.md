# 安全策略计数、封禁与 IPS 行为

本文档记录 v1.0.4 安全修复后的实际行为，以及尚未修复的 API 泛洪多作用域限制。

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

计数达到 `ipBan.threshold` 时调用：

```text
blockIp(ip, 'ips', ipBan.minutes)
```

写入 IP `global` 封禁并执行 `countGlobal('ip')`。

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

## 5. 已知未修复：API 泛洪多作用域优先级

API 泛洪规则允许放在 `ip`、`account`、`global` 三个作用域，但中间件按固定顺序只取第一个存在的规则：

```text
accountRule ?? ipRule ?? globalRule
```

因此：

- 同时配置账户和 IP：只走账户
- 同时配置 IP 和全局：只走 IP
- 低优先级规则会静默不生效

API 泛洪本身只计数、不封禁，这是当前设计。该优先级问题本次不修，后续版本需要明确“只取一个”还是“多作用域累加”。

## 6. 访客公开信息

访客公开接口不再返回：

```text
ownerUsername
expiresAt
```

只保留 `hasPassword`，避免泄露分享者身份和链接有效期。访客页相应改为通用标题。
