# CloudBox 运行时进程清理与服务器专用假设

> 适用于 v1.0.7 及后续版本的 Windows 部署。
> 本文记录离线下载、7za、ClamAV 辅助进程的归属策略、启动清理位置，以及发布前必须确认的服务器假设。

## 1. 服务器假设

CloudBox 的进程清理按**进程映像名**执行：

```text
aria2c.exe
7za.exe
7z.exe
clamscan.exe
clamdscan.exe
```

因此默认假设这台 Windows 服务器是 **CloudBox 专用机**，不运行其它依赖同名进程的业务。

如果服务器上还存在其它 aria2、7-Zip 或 ClamAV 任务，必须改为按可执行文件路径/父进程匹配后再清理，否则可能误杀其它业务进程。

## 2. 启动清理不能放在 createCoreServices

`createCoreServices()` 是每次创建服务实例都会调用的工厂函数，测试会并行创建多个实例。

清理 **7za/clamscan** 的代码如果放在这里，会：

- 每创建一个测试实例就执行一次 `taskkill /F /IM ...`
- 并行测试互相杀掉正在使用的 7za
- 造成 ZIP 探测、解压、压缩、配额测试随机失败

正确位置：

```text
src/server-entry/context.ts
createHeadlessContext()
```

正式 headless 进程启动时执行一次，测试的 `createCoreServices()` 不再触发全局清理。

## 3. aria2 启动清理

`DownloaderService` 在第一次创建时清理遗留 aria2，避免上次服务异常退出后 aria2 继续空跑。

清理使用模块级 Promise：

```text
第一个 DownloaderService 实例发起一次 taskkill
后续实例复用同一个 Promise
```

这样测试并行创建多个服务实例时，不会每个实例都重复杀 aria2。

服务关闭时同时调用 `DownloaderService.shutdown()`，并清理辅助进程。

## 4. 运行时归属对账

### aria2

- 每 30 秒检查一次 aria2 的 active/waiting 任务
- 不属于当前 TaskService 控制器的 GID 会被 `forceRemove`
- TaskService 标记 running、但控制器已不存在的任务会被标记失败

### 7za / ClamAV

- 启动、关闭时清理遗留进程
- 每 60 秒检查：如果当前没有对应类型的运行任务，且进程超过 10 分钟，则清理
- 任务取消、超时时仍会终止对应子进程

## 5. 发布前检查清单

1. 确认服务器没有其它 aria2/7za/clamscan 业务
2. 重启 CloudBox 服务
3. 确认：
   ```text
   1250 管理端可访问
   8686 用户 Web 可访问
   ```
4. 确认没有遗留进程：
   ```powershell
   Get-Process aria2c,7za,7z,clamscan,clamdscan -ErrorAction SilentlyContinue
   ```
5. 确认 `.tasks.json` 中没有异常的 running 记录
6. 确认临时下载目录没有大量孤儿 ISO：
   ```text
   storage/<user>/.cloudbox-downloads/
   ```

## 6. 相关实现位置

```text
src/core/services/auxiliaryProcess.ts
src/core/container.ts
src/server-entry/context.ts
src/server-entry/serviceController.ts
src/core/services/downloaderService.ts
```

## 7. 已知限制

- 进程清理是映像名级别，不是路径级别
- 服务重启会结束正在运行的下载/压缩/解压/查杀任务，不自动恢复
- 7za/ClamAV 的运行时清理有 10 分钟保护窗，避免误杀压缩包预览等短时任务
- 如果未来需要多实例部署，必须重新设计进程归属，不能继续使用全局 `taskkill /IM`
