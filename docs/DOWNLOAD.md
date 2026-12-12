# CloudBox 1.0.7 离线挂机下载

## 架构

- 外部进程：`resources/bin/aria2c.exe`
- 通信：aria2 JSON-RPC，仅监听 `127.0.0.1`，随机端口 + 随机 secret
- Node 不实现下载协议，只负责：
  - URL / 磁力链校验
  - SSRF 防护
  - 队列与任务状态
  - 配额轮询与最终落盘
  - 文件移动、配额更新和 `file.uploaded` 事件

## 任务流

```text
POST /api/files/offline-download
  → 校验 URL / 磁力链
  → dns.lookup 解析真实 IP，拒绝私网/本机
  → 创建 TaskService download 任务
  → ConcurrencyGate 排队
  → aria2.addUri
  → 每秒 tellStatus
  → 配额超限：forceRemove + 清理 + failed
  → 下载完成：runExclusive → stat 总大小 → 配额复核 → rename
  → used_bytes + file.uploaded + download.completed
```

## 资源限制

所有值来自底层设置：

```text
downloadMaxOverallDownloadLimit  默认 10MB/s
downloadMaxOverallUploadLimit    默认 1MB/s
downloadConcurrent               默认 3
downloadMaxConnectionsPerServer  默认 16
downloadBtMaxPeers               默认 55
downloadDiskCacheBytes           默认 64MB
```

其他固定/可调项：

```text
file-allocation  none 或 trunc（默认 none，不使用 prealloc）
bt-enable-lpd    false（默认）
enable-dht6      false（默认）
```

## SSRF 双层

1. WAF/IPS 对 JSON body 中的 URL 进行规则检查与计数（包含云 metadata 特征）。
2. `downloaderService` 使用 `dns.lookup(host, { all: true })`，任一私网/本机地址即拒绝。
3. aria2 通过本机 HTTP/HTTPS 代理访问网络：
   - HTTP 3xx 直接返回 403，阻止跟随。
   - HTTPS CONNECT 目标重新校验，拒绝私网目标。

## BT

- `allow_user_bt` 默认关闭。
- 磁力链和 `.torrent` 仅在开启后允许。
- BT 大小未知，完全依赖每秒 `completedLength + usedBytes > quota` 中断。
- `ctx.download.getPeers` 返回 `aria2.getPeers` 的 IP、端口、上下行速度和 peerId。

## 插件

新增 scope：

```text
download.read
download.write
```

插件必须声明并由管理员在插件页授权。详见 `docs/PLUGIN_API.md`。
