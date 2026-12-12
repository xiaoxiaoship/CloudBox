# CloudBox v1.0.8 发布说明

> 发布日期：2026-12-13

## 离线下载

### aria2 引擎

- Windows x64 引擎从官方 aria2 1.37.0 替换为 Motrix fork `1.37.0-motrix.27`
- 包含 DNS select-loop 重传、DNS 服务器失败切换和 Windows 连接地址回退
- 源码：https://github.com/motrixapp/aria2/tree/v1.37.0-motrix.27
- 许可证：GPL-2.0；来源与二进制说明见 `resources/bin/NOTICE-aria2-motrix.txt`

### 单文件后缀保留

单文件 BT / 磁力 / HTTP 下载在最终落盘时，如果任务名没有扩展名，会自动保留实际文件后缀。

```text
07                  → 07.mp4
magnet-K2NFMAD2     → magnet-K2NFMAD2.flac
```

用户明确填写的后缀不会被替换：

```text
custom.webm         → custom.webm
```

多文件 BT 任务仍保留种子目录结构，目录内文件原名不变。

### Windows 长路径修复

下载临时目录从：

```text
storage/<user>/.cloudbox-downloads/<完整UUID>/
```

改为：

```text
<tempDir>/downloads/<12位任务短ID>/
```

避免种子内部的超长目录名和文件名叠加用户目录、完整 UUID 后超过 Windows 260 字符限制。

最终网盘路径不变：

```text
storage/<user>/离线下载/...
```

### 下载 URL 与 Tracker 上限

- 用户 Web 单条下载 URL 默认上限从 4,096 提高到 65,536 字符。
- 磁力链接默认只保留前 30 个 tracker，并在校验前去重，避免超长 tracker 列表拖慢任务创建。
- URL 长度和 Tracker 上限已移入「底层安全控制」，管理员可调整。

### 管理员附加 Tracker

- 设置 → 功能控制新增“附加 Tracker”
- 仅管理员可见，用户 Web 不暴露
- 仅当磁力链接没有可用 tracker 时追加
- 最多 10 个，仅支持 http/https/udp，复用公网地址校验
- `.torrent` 文件暂不追加

### 临时目录生命周期

- 下载完成后，通过 `rename` 移动到最终路径，不是复制
- 落盘成功后删除临时目录
- 任务取消/失败时删除临时目录
- 服务启动时清理无活动任务的临时目录
- 旧版 `.cloudbox-downloads` 遗留目录在启动时清理；旧任务不能续传
- 手动/自动缓存清理覆盖新临时目录，并兼容旧路径
- 新目录与最终存储不在同一卷时 `rename` 可能失败，不会自动跨盘复制

详见 `docs/CLEANUP_MECHANISMS.md`。

## 更新与关于

- “开源项目与致谢”中补充 `ddns-go`。
- DDNS 说明只保留在致谢列表中的项目名称，不单独展开长说明。

## 验证

```text
TypeScript typecheck: pass
Automated tests: 222 pass / 0 fail
```

---

# CloudBox v1.0.8 Release Notes

> Release date: 2026-12-13

## aria2 engine

- Windows x64 engine replaced from upstream aria2 1.37.0 with the Motrix fork `1.37.0-motrix.27`.
- Includes DNS select-loop retransmission, DNS server failover and Windows address failover.
- Source: https://github.com/motrixapp/aria2/tree/v1.37.0-motrix.27
- License: GPL-2.0; binary/source notice in `resources/bin/NOTICE-aria2-motrix.txt`.

## Offline downloads

- Preserve the actual file extension for single-file BT/magnet/HTTP downloads when the task name has no extension.
- Explicit user-provided extensions are never replaced.
- Multi-file torrent directory structures are unchanged.
- Download temp path shortened to `<tempDir>/downloads/<shortTaskId>` to avoid Windows MAX_PATH failures from long torrent paths.
- Final download path remains `storage/<user>/离线下载/...`.
- Completed downloads are moved with `rename`, then the temp directory is removed.
- Cancelled/failed tasks clean their temp directory; startup and cache cleanup cover orphans.
- Legacy `.cloudbox-downloads` directories are removed at startup and cannot be resumed.
- Cross-volume temp/storage paths may fail on rename; there is no automatic copy fallback.

## Download URL and tracker limits

- User Web download URL default limit raised from 4,096 to 65,536 characters.
- Only the first 30 magnet trackers are retained by default, deduplicated before validation.
- Both limits are now configurable under Lower-level security.

## Admin-only extra trackers

- New “Extra trackers” field under Settings → Feature Controls.
- Admin-only; not exposed in the user Web.
- Appended only when a magnet has no usable tracker.
- Max 10 entries; http/https/udp only; public-host validation reused.
- `.torrent` files are not modified.

## Update / About

- Added `ddns-go` to the credits list.
- DDNS remains a name-only credit; no separate long description block.

## Verification

```text
TypeScript typecheck: pass
Automated tests: 222 pass / 0 fail
```
