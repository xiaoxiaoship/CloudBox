# CloudBox 清理机制说明

> 适用于 v1.0.5 及后续版本。
> 本文记录临时文件、下载残留、上传残留、更新包、日志和进程清理的实际行为。

## 1. 下载临时目录

下载任务使用隐藏目录：

```text
storage/<user>/.cloudbox-downloads/<taskId>/
```

包含：

- HTTP/FTP/BT 下载中的文件
- `.aria2` 控制文件
- BT metadata / 实际文件
- 打包临时文件

### 任务取消/失败

`fail()` / `cancel` 会：

```text
forceRemove aria2 GID
删除当前任务的 .cloudbox-downloads/<taskId>
清空 residualPaths
```

如果文件被占用导致删除失败：

```text
保留 residualPaths
交给缓存清理
```

### 服务启动清理

headless 启动后执行一次：

```text
遍历 storage/*/.cloudbox-downloads/
删除没有 active TaskService 记录的目录
```

启动时 TaskService 会把 running / queued / paused / scanning / pending 全部标记失败，因此旧任务的临时目录会被删除。

### 缓存清理

手动或自动缓存清理会删除：

```text
没有对应 TaskService 记录
且 mtime 超过 1 小时
```

的 `.cloudbox-downloads/<taskId>` 目录。

缓存清理默认：

```text
cacheCleanup.autoEnabled = false
cacheCleanup.intervalHours = 24
```

需要管理员手动开启自动清理。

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
- 下载清理失败留下的临时目录

缓存清理会：

```text
按 residualPaths 删除文件/目录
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
保留 30 天
超过 maxLogSizeMB 时裁剪
```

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

# 下载临时目录
Get-ChildItem 'C:\ProgramData\CloudBox\storage' -Recurse -Directory -Filter '.cloudbox-downloads'

# 更新包目录
Get-ChildItem 'C:\ProgramData\CloudBox\tmp\updates' -ErrorAction SilentlyContinue
```

确认没有异常残留后再发布。
