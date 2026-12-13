# CloudBox v1.0.9 发布说明

> 发布日期：2026-12-13

## 离线下载引擎

- HTTP / HTTPS / BT / 磁力任务改用 aria2-next 3.1.4（Windows x64，libtorrent 2.1）
- FTP 任务继续使用旧 aria2c 引擎，避免功能回退
- 两个引擎按任务类型选择，共享同一套任务、配额和审计
- aria2-next 状态目录放在临时目录下，不写入用户网盘

aria2-next 来源：https://github.com/AnInsomniacy/aria2-next/tree/v3.1.4  
许可证：GPL-2.0；二进制说明见 `resources/bin/NOTICE-aria2-next.txt`。

## 防吸血（默认开启）

设置 → 功能控制 → 离线下载 / BT：

- `启用防吸血`
- 导入 `ipfilter.dat`
- 查看当前规则数和最近自动阻断记录

开启后，aria2-next 启动参数包含：

```text
--bt-encryption=required
--max-upload-limit=131072
--seed-ratio=1.0
```

“底层安全控制”新增：

```text
单任务上传限速        downloadMaxUploadLimit
做种分享率上限        downloadSeedRatio
防吸血上传阈值        downloadPeerBanUploadLimit
防吸血持续时间        downloadPeerBanSeconds
```

注意：aria2 的 `--max-upload-limit` 是**每个任务/种子**的上传限制，不是每个 Peer 的限速；单 Peer 的恶意上传由行为检测阻断。

## Peer 黑名单和行为检测

- 内置迅雷、QQ 旋风等 Peer ID 前缀检测
- 支持导入 eMule DAT / P2P / CIDR 格式的 `ipfilter.dat`
- 导入新文件时清理旧版本；缓存清理也会清理不使用的版本
- 通过 aria2-next 原生 `aria2.setBtPeerBlocklist` 立即替换规则并断开命中 Peer
- 定时检查活动 BT 任务的 `getPeers`
- 使用 aria2-next 返回的真实 Peer `progress` 判断：
  - 进度 ≤ 1%
  - 非 seeder
  - 下载速度为 0
  - 上传持续超过阈值
- 命中后加入 IP 阻断表，记录审计日志和“最近自动阻断”

限制：

- Peer ID 命中后按 IP 阻断，同一 NAT 后的正常 Peer 可能受影响
- Peer ID 只使用保守前缀列表，避免误伤 qBittorrent/Transmission 等正常客户端
- IPv6 规则由 aria2-next 原生解析；本地行为检测的进度匹配主要针对 IPv4
- 防吸血参数在下载引擎下次启动时完整生效

## RPC 优化

- 只读 RPC 在途合并：相同 method + 参数并发时只发一次请求
- 节点弹窗原有单飞保护保留
- Peer 轮询、任务状态轮询和节点弹窗共享 aria2-next 的 RPC 连接
- 任务队列不再因 Peer 查询重复堆叠

## 节点面板

“查看节点”新增：

- 进度
- 客户端名称（aria2-next 的 peerClientName / Peer ID 解析）
- 归属地（geoip-lite / MaxMind GeoLite）
- 状态：正常 / 已阻断

## 发布前修复与审计

- 管理端新增“查看当前黑名单”，显示导入规则和自动阻断 IP
- 修复防吸血启动参数指向临时目录的问题，改为使用持久化 `ipfilter.dat`
- 删除 `downloadDiskCacheBytes` 和旧引擎 `--disk-cache`
- 删除“IPv6 DHT”设置、UI 和 `--enable-dht6`
- 节点表格固定列宽，IPv6 地址不再撑乱布局
- 暂停任务重启后保持暂停；迁移到 aria2-next 时首次继续执行完整性校验
- 通过 npm override 将 `geoip-lite` 的 `ip-address` 提升到 10.7.7
- 完整静态审计见 `docs/STATIC_AUDIT-v1.0.9.md`

## 验证

```text
TypeScript typecheck: pass
Web typecheck: pass
Automated tests: 234 pass / 0 fail
```

新增测试覆盖：

- aria2-next HTTP 下载
- 旧 aria2 FTP 引擎启动
- RPC 并发合并
- Peer 黑名单导入和原生 RPC
- Peer ID / ipfilter.dat 解析
- 持续零下载高上传检测
- 有进度 Peer 不误伤
- 防吸血关闭时不阻断

## 未包含

- 未修改 aria2-next 源码
- 未实现 per-peer 上传限速（引擎不提供该能力）
- 依赖审计仍有 3 个历史 high，需单独升级评估

---

# CloudBox v1.0.9 Release Notes

> Release date: 2026-12-13

## Offline download engines

- HTTP/HTTPS/BT/magnet tasks now use aria2-next 3.1.4 (Windows x64, libtorrent 2.1).
- FTP tasks keep the legacy aria2c engine so FTP support is not lost.
- Both engines share the same task, quota and audit services.
- aria2-next state is kept under the temp directory, not the user storage tree.

## Anti-leech (enabled by default)

Settings → Feature Controls → Offline downloads / BT:

- Enable anti-leech
- Import `ipfilter.dat`
- See rule count and recent automatic blocks

When enabled, aria2-next starts with:

```text
--bt-encryption=required
--max-upload-limit=131072
--seed-ratio=1.0
```

Lower-level security now exposes:

```text
Per-task upload limit       downloadMaxUploadLimit
Seed ratio                  downloadSeedRatio
Abusive upload threshold    downloadPeerBanUploadLimit
Abuse duration              downloadPeerBanSeconds
```

Note: aria2's `--max-upload-limit` is per task/torrent, not per peer. Per-peer abuse is handled by the behaviour guard.

## Peer blocklist and behaviour guard

- Built-in Thunder/QQ peer-ID prefix detection.
- eMule DAT / P2P / CIDR `ipfilter.dat` import.
- New imports replace and clean old versions; cache cleanup removes unused versions.
- Uses aria2-next `aria2.setBtPeerBlocklist` to replace rules and disconnect matched peers immediately.
- Periodically inspects active BT tasks with `getPeers`.
- Uses aria2-next's real peer `progress`:
  - progress ≤ 1%
  - not a seeder
  - zero download speed
  - sustained upload above threshold
- Matching peers are added to the IP blocklist and recorded in audit/recent-block views.

Limitations:

- Peer-ID matches are enforced by IP, so a NAT sharing the same public IP may be affected.
- Peer-ID matching is deliberately conservative to avoid blocking normal clients.
- IPv6 rules are parsed natively by aria2-next; local behaviour matching focuses on IPv4.
- Anti-leech options fully apply on the next download-engine start.

## RPC optimisation

- In-flight coalescing for read-only RPCs with identical method and parameters.
- Existing peer-dialog single-flight retained.
- Peer polling, task status polling and the peer dialog share aria2-next RPC.
- Task queue no longer piles up duplicate peer requests.

## Peer panel

The peer dialog now shows progress, client name, country/region and normal/blocked status.

## Pre-release audit and fixes

- Added “View current blocklist” to show imported rules and automatic blocks.
- Fixed the anti-leech startup argument to use the persistent `ipfilter.dat`, not the temp directory.
- Removed `downloadDiskCacheBytes` and legacy `--disk-cache`.
- Removed the IPv6 DHT setting, UI and `--enable-dht6`.
- Fixed peer table columns so IPv6 addresses no longer distort the layout.
- Paused tasks stay paused across restarts; migration to aria2-next runs an integrity check on first resume.
- `geoip-lite` now uses `ip-address` 10.7.7 through an npm override.
- Full audit: `docs/STATIC_AUDIT-v1.0.9.md`.

## Verification

```text
TypeScript typecheck: pass
Web typecheck: pass
Automated tests: 234 pass / 0 fail
```
