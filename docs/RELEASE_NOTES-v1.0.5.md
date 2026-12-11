# CloudBox v1.0.5 发布说明

## 离线下载

- 支持 HTTP / HTTPS / FTP / BT / magnet
- 基于外部 aria2 1.37 JSON-RPC，下载逻辑不在 Node 内重复实现
- 单任务最大连接数 16
- 整体下载超时默认 30 天，可设置 1 小时–90 天
- aria2 RPC 超时默认 60 秒；tellStatus 连续 5 次超时才失败
- BT metadata 等待默认 12 小时
- BT peers 查询使用独立超时，默认 300 秒，单次查询
- 暂停时间不计入整体下载/BT metadata 等待
- magnet tracker 过滤：丢弃解析失败或私网的 tracker，不再拒绝整条链接
- 跟随 aria2 metadata 后的 followedBy GID，避免实际下载被误判为孤儿任务
- 失败/取消任务重开前检查旧 infohash，避免 `already registered`

## 任务队列

- 页面刷新不再取消后端任务
- 服务重启结束任务，不自动恢复
- 清除列表只清终态任务
- 暂停/运行/排队任务保留
- 仅已取消和失败任务显示重开
- 下载/上传显示已完成大小、总大小、速度和预计剩余时间
- 压缩/解压/查杀只显示状态，不再显示虚假进度
- 任务队列常驻入口恢复旧面板样式

## 文件与预览

- PNG/JPEG/GIF/WebP/BMP 增加真实文件头兜底
- 允许安全位图的实际类型与扩展名不完全一致
- 音频文件增加文件列表图标
- 压缩包文件名使用 UTF-8 输出
- 文件夹显示递归大小
- 支持文件夹压缩，递归计入大小/配额
- 当前目录内压缩不再带入父目录

## 更新

- 更新页支持手动导入 `CloudBox-Setup-*-x64.exe` / `CloudBox-Server-*-x64.exe`
- 服务端流式计算 SHA-256，并与 GitHub Release digest 核对
- 校验后进入待安装，必须管理员确认
- 安装结束自动删除更新包；缓存清理覆盖 `tmp/updates`
- 更新红点移动到“更新-关于”入口

## 管理端

- 用户列表默认按 ID 升序
- 用户管理/文件列表补充排序箭头
- 管理概览上传/下载按服务器视角统计
- 高级模式默认移除改名/头像频率限制
- 清理高/低级进程归属与启动清理

## 第三方组件

- aria2 1.37.0（GPL-2.0）
- OpenSSL（Apache-2.0）
- 7-Zip / 7za（LGPL / unRAR restriction）
- 详见 `THIRD_PARTY_NOTICES.md` 与 `resources/bin/`

## 验证

```text
TypeScript typecheck: pass
Automated tests: 212 pass / 0 fail
```

---

# CloudBox v1.0.5 Release Notes

## Offline downloads

- HTTP / HTTPS / FTP / BT / magnet support
- External aria2 1.37 JSON-RPC engine
- 16 connections per task
- 30-day default overall timeout, configurable 1 hour–90 days
- 60-second default aria2 RPC timeout; 5 consecutive `tellStatus` failures
- 12-hour default BT metadata grace period
- Independent BT peers timeout, 300 seconds, single attempt
- Paused time is excluded from overall and BT metadata timers
- Invalid/private magnet trackers are removed instead of rejecting the whole magnet
- aria2 `followedBy` GID is tracked so the real download is not treated as an orphan
- Restart checks old infohash to avoid `already registered`

## Task queue

- Page refresh no longer cancels backend tasks
- Service restart ends tasks without auto-resume
- Clear-list removes terminal tasks only
- Running / queued / paused tasks are preserved
- Restart action only for cancelled/failed tasks
- Download/upload rows show completed size, total size, speed and ETA
- Compress/extract/scan rows show status only
- Persistent queue entry with the previous panel style

## Files and previews

- Image magic-byte fallback for PNG/JPEG/GIF/WebP/BMP
- Safe raster content may be shown when extension and actual type differ
- Audio file icon added
- UTF-8 archive filename output
- Recursive folder size
- Folder compression with recursive size/quota accounting
- No parent folder injected when compressing inside a folder

## Updates

- Manual import of `CloudBox-Setup-*-x64.exe` / `CloudBox-Server-*-x64.exe`
- Server-side SHA-256 verification against GitHub Release digest
- Verified package enters pending-install state; admin confirmation required
- Package deleted after install; cache cleanup covers `tmp/updates`
- Update dot moved to “Update / About”

## Admin

- Users list defaults to ascending ID
- Sort arrows added to user/file lists
- Dashboard upload/download counters use server-side direction
- Advanced mode no longer has default rename/avatar rate limits
- Process ownership and startup cleanup hardened

## Third-party components

- aria2 1.37.0 (GPL-2.0)
- OpenSSL (Apache-2.0)
- 7-Zip / 7za (LGPL / unRAR restriction)
- See `THIRD_PARTY_NOTICES.md` and `resources/bin/`
