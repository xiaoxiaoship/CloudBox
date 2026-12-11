# 手动导入更新包规划（已实现）

## 目标

在管理端新增“更新”页，支持手动上传更新包，解决自动下载更新包过慢/失败的问题。

要求：

- 仍然优先与 GitHub Release 核对 SHA-256
- 校验通过后才允许安装
- 管理端上传到服务器
- 安装成功/失败后自动删除更新包
- 缓存清理也覆盖更新包目录

## 现有基础

```text
UpdateService:
  - 读取 GitHub Release
  - 解析 asset.name / asset.url / asset.size / asset.digest
  - downloadAsset() 流式计算 SHA-256
  - 有 digest 时校验

UpdateManager:
  - 管理 downloading/downloaded/installing 状态
  - 调用 install(filePath)

scheduleServerUpdate:
  - 停止 CloudBox 服务
  - 静默执行 Inno Setup 安装包
  - 重新启动服务
```

更新包目录：

```text
C:\ProgramData\CloudBox\tmp\updates
```

## 建议方案

### 1. 管理端“更新”页

页面包含：

```text
当前版本
最新 GitHub 版本
自动检查/下载状态
手动导入更新包
SHA-256 展示与校验结果
安装按钮
```

手动导入流程：

```text
选择 .exe 更新包
→ 上传到服务器临时目录
→ 服务端流式计算 SHA-256
→ 与 GitHub Release 资产 digest 对比
→ 通过后进入“已校验”状态
→ 管理员确认安装
```

### 2. 后端接口

建议新增：

```text
POST /api/admin/update/import
```

要求：

- 管理员会话
- CSRF
- 上传大小限制
- 仅接受 `CloudBox-Server-*-x64.exe`
- 写入：

```text
dataDir/tmp/updates/import-<uuid>.part
```

上传完成后原子重命名为正式文件名。

### 3. SHA-256 核对

优先顺序：

1. GitHub Release asset 的 `digest`
2. Release 中附带的 `SHA256SUMS` / `.sha256` 资产
3. Release body 中明确提供的 SHA-256

如果 GitHub 不可达或没有可核对值：

```text
标记为“未校验”
默认不允许安装
需要管理员显式勾选“我确认此包来源可信”
并写入审计日志
```

不能只相信客户端上传时提供的哈希，必须服务端重新计算。

### 4. 安装

复用：

```text
UpdateManager.install(filePath)
scheduleServerUpdate()
```

导入后不自动安装，必须由管理员点击“安装”并二次确认。

### 5. 自动删除

- 上传失败/校验失败：立即删除临时包
- 安装成功：安装脚本在安装器退出后删除包
- 服务重启后清理超过 1 小时的更新包
- 缓存清理新增：

```text
dataDir/tmp/updates/
```

但正在等待安装的包不能删，需要 `UpdateManager` 暴露当前待安装文件路径。

## 安全注意

- 不执行未校验的任意 EXE
- 校验版本必须大于当前版本，默认拒绝降级
- 校验文件名与 Release 资产匹配
- 审计记录：上传人、文件名、大小、SHA-256、校验来源、安装结果
- 更新包上传接口独立限流
- 不允许通过路径参数指定任意服务器文件

## 需要确认

1. 是否允许“GitHub 无法核对时，管理员手动确认后安装”？
2. 手动导入是否只支持 `CloudBox-Server-*-x64.exe`，还是也支持 GUI Setup？
3. 安装是否必须管理员再次确认，还是上传校验后自动进入待安装状态？
4. 更新包保留时间是否统一为 1 小时？
