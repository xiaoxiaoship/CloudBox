# CloudBox 清理机制说明

> 适用于 v1.0.9 及后续版本。
> 本文记录临时文件、下载残留、上传残留、更新包、日志和进程清理的实际行为。

## 1. 下载临时目录

当前下载任务使用短路径临时目录：

```text
<tempDir>/downloads/<shortTaskId>/
```

默认 `tempDir` 为 `dataDir/tmp/uploads`，实际为：

```text
dataDir/tmp/uploads/downloads/<shortTaskId>/
```

`shortTaskId` 是任务 UUID 去掉连字符后的前 12 位。

选择短路径的原因：BT 种子内部经常包含很长的目录名和文件名；旧路径：

```text
storage/<user>/.cloudbox-downloads/<完整UUID>/
```

叠加种子内部路径后容易超过 Windows 默认 260 字符限制，aria2 会报：

```text
Failed to open the file ... cause: The system cannot find the path specified.
```

临时目录包含：

- HTTP/FTP/BT 下载中的文件
- `.aria2` 控制文件
- BT metadata / 实际文件

### 下载完成后的落盘

完成后调用 `FileService.commitDownloaded`，把临时文件移动到最终网盘目录：

```text
单文件：rename 临时文件 → 最终文件
多文件：rename 整个临时目录 → 最终目录
```

随后 `DownloaderService.finish` 删除：

```text
<tempDir>/downloads/<shortTaskId>/
```

这是**移动，不是复制**。默认 `tempDir` 和 `storageRoot` 都在 `C:\ProgramData\CloudBox` 下，通常在同一卷；如果自定义到不同磁盘/卷，`rename` 可能失败，任务会报“下载文件落盘失败”，不会自动退化为跨盘复制。

### 任务取消/失败

`fail()` / cancel 会：

```text
forceRemove aria2 GID
删除当前任务的 <tempDir>/downloads/<shortTaskId>/
清空 residualPaths
```

如果文件被占用导致删除失败：

```text
保留 residualPaths
交给缓存清理
```

### 服务启动清理

启动后执行一次 `sweepOrphans()`：

- 遍历 `<tempDir>/downloads/`
- 删除没有 active TaskService 记录的目录
- 保留仍在 pending / queued / running / paused / scanning 的任务目录

旧版遗留目录：

```text
storage/<user>/.cloudbox-downloads/
```

启动时会被全部清理。旧任务无法被新控制器恢复，保留只会留下隐藏的半成品。

### 缓存清理

手动或自动缓存清理会删除：

```text
<tempDir>/downloads/<shortTaskId>/
```

条件：

- 没有对应 active TaskService 记录
- mtime 超过 1 小时

同时兼容清理旧版 `.cloudbox-downloads` 目录。

缓存清理默认：

```text
cacheCleanup.autoEnabled = false
cacheCleanup.intervalHours = 24
```

需要管理员手动开启自动清理。

### Windows 路径限制

短临时路径只保证**临时路径**不因根目录过长而超限；如果最终网盘路径本身超过 260 字符，或自定义存储目录很长，`rename` 仍可能失败。当前没有依赖 `LongPathsEnabled`，也没有自动截断种子内部文件名。

## 2. 上传临时文件

上传过程中使用：

```text
dataDir/tmp/uploads/*.part
```

缓存清理会删除超过 1 小时的 `.part` 文件。

上传成功后临时文件立即删除；上传失败也会清理对应临时文件。

## 3. 任务残留路径

失败或取消的任务可能保留：

```text
residualPaths
```

例如：

- 解压失败后生成的半个目录
- 压缩失败留下的半成品 zip
- 下载清理失败留下的临时目录（新路径记录为 `downloads/<shortTaskId>`）

缓存清理会：

```text
按 residualPaths 删除文件/目录
新下载残留解析到 tempDir，旧下载残留解析到用户网盘目录
然后 clearResidual(task.id)
```

## 4. 更新包目录

更新包目录：

```text
dataDir/tmp/updates/
```

包括：

- 自动下载的安装包
- 手动导入的安装包
- `.part` 临时文件
- 更新脚本

清理规则：

- 导入失败：立即删除
- 安装成功：安装脚本在安装器退出后删除更新包
- 缓存清理：删除超过 1 小时的更新包

## 5. 日志清理

审计日志：

```text
保留天数由底层安全设置 auditRetentionDays 控制
默认 30 天
设为 0 = 永久保留，不按时间删除
保留期大于 0 时，clearResourceCache() 删除早于 N 天的审计日志
无论保留期为何值，超过 maxLogSizeMB 时仍按大小上限裁剪
```

## 5.1 流量统计清理

每日流量按小时保存在 `traffic_hourly` SQLite 表；清理入口同样是 `clearResourceCache()`：

```text
保留期由底层安全设置 trafficRetentionDays 控制
默认 0 = 永久保留，不删除任何每日流量行
大于 0 时删除早于当前时间 N 天的行
由 clearResourceCache() 执行
跟随 cacheCleanup.autoEnabled / intervalHours 自动清理
手动“清理资源缓存”同样生效
```

实时流量是内存计数，服务重启后重新从 0 累计；每日流量的历史小时桶默认永久保留。流量统计的保留期与任务队列的 `taskRetentionHours`、审计日志的 `auditRetentionDays`（默认 30 天）均独立。

管理端还提供：

```text
导出日志
清空日志
```

清空日志只删除日志记录，不影响用户文件。

## 6. 进程清理

### aria2

- headless 启动清理遗留 aria2
- 服务关闭时终止 aria2
- 每 30 秒对账：
  - 不属于当前控制器的 GID 会被移除
  - 同 infohash 的 aria2 follow GID 不会被误删
  - 任务 running 但控制器不存在时标记失败

### 7za / clamscan

- headless 启动/关闭时按进程名清理
- 每 60 秒检查无对应运行任务且超过 10 分钟的辅助进程
- 任务取消/超时终止对应子进程

详见 `docs/RUNTIME_PROCESS_CLEANUP.md`。

## 7. 不会被清理的内容

- 用户已正常上传的文件
- 已提交到用户网盘的下载文件
- 用户普通目录中的其它文件
- 正常完成的压缩/解压结果

清理只针对隐藏临时目录、失败残留、上传临时文件、更新包和日志。

## 8. 已知限制

- 服务重启会结束任务，不自动续传
- 运行中产生的孤儿下载目录，默认要等手动缓存清理或下次启动；自动缓存清理默认关闭
- 文件被占用时，单次清理可能失败，依赖后续缓存清理
- 进程清理按映像名执行，默认假设服务器为 CloudBox 专用机

## 9. 发布前检查

```powershell
# 遗留进程
Get-Process aria2c,7za,7z,clamscan,clamdscan -ErrorAction SilentlyContinue

# 当前下载临时目录
Get-ChildItem 'C:\ProgramData\CloudBox\tmp\uploads\downloads' -Directory

# 旧版遗留临时目录（新版本启动时会清理）
Get-ChildItem 'C:\ProgramData\CloudBox\storage' -Recurse -Directory -Filter '.cloudbox-downloads'

# 更新包目录
Get-ChildItem 'C:\ProgramData\CloudBox\tmp\updates' -ErrorAction SilentlyContinue
```

确认没有异常残留后再发布。
