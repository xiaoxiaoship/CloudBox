# 离线下载延迟与超时机制

> 适用于 v1.0.9 及后续版本。
> 本文记录 CloudBox 离线下载当前的超时设置、重试策略、暂停计时和已知限制。

## 1. 底层可配置项

位置：

```text
设置 → 底层安全控制
```

| 设置键 | 界面名称 | 默认值 | 允许范围 |
|---|---|---:|---:|
| `downloadTimeoutSeconds` | 离线下载最大运行时间 | 30 天 | 1 小时–90 天 |
| `downloadRpcTimeoutSeconds` | aria2 RPC 超时 | 60 秒 | 10–600 秒 |
| `downloadBtMetadataTimeoutSeconds` | BT metadata 等待 | 12 小时 | 10 分钟–7 天 |

v1.0.9 起：

- HTTP/HTTPS/BT/磁力使用 aria2-next，FTP 使用旧 aria2c。
- 只读 RPC 并发请求会按 method + 参数合并，减少 peers/状态轮询压力。
- 防吸血定时检查使用 aria2-next 的真实 Peer progress；检查本身也做了单飞，不会因 RPC 超时无限堆叠。

### 默认值

```text
整体下载：2592000 秒 = 30 天
RPC：60 秒
BT metadata：43200 秒 = 12 小时
```

## 2. 整体下载超时

起点：

```text
任务拿到下载并发槽、进入 runController 后才开始计时
```

排队阶段不计时。

暂停时：

```text
记录 pausedAt
继续时把暂停时长补回 startedAt
```

因此暂停时间不计入整体超时。

超时后：

```text
forceRemove aria2 GID
清理任务临时目录
任务 failed
```

错误：

```text
下载超时
```

## 3. aria2 RPC 超时

所有 RPC 单次请求使用：

```text
downloadRpcTimeoutSeconds
```

默认 60 秒。

### tellStatus 轮询

```text
单次超时：不失败
连续 5 次超时：任务 failed
```

失败错误通常来自 Node fetch：

```text
The operation was aborted due to timeout
```

### peers 查询

```text
使用同一个 RPC 超时
最多尝试 5 次
```

以下情况返回空节点列表：

```text
No peer data is available
The operation was aborted due to timeout
timeout
```

不会判任务失败，也不会再触发 `system.error`。

### addUri

```text
单次提交
使用 RPC 超时
```

不自动重试，避免重复注册同一个 URL/infohash。

### pause / unpause / forceRemove

```text
单次控制 RPC
```

不作为持久重试任务。

## 4. BT metadata 等待

触发条件：

```text
aria2 status = complete
files 只有 [METADATA]
```

等待：

```text
downloadBtMetadataTimeoutSeconds
默认 12 小时
```

暂停时同步补回暂停时长。

超时错误：

```text
仅获取到种子信息，12 小时内未下载到实际文件
```

注意：

- BT 一直 `active`、0 peers 时不会触发该判断
- 这种情况没有独立超时，会一直保持 running，直到整体下载超时

## 5. aria2 自身网络超时

以下为 aria2 默认值，CloudBox 暂未单独覆盖：

```text
connect-timeout：60 秒
timeout：60 秒
max-tries：5
```

可能错误：

```text
Timeout.
Got EOF from the server.
```

这类错误由 aria2 直接返回，会进入任务失败流程。

## 6. 固定内部延迟

| 项目 | 值 | 说明 |
|---|---:|---|
| aria2 RPC 启动等待 | 10 秒 | 超时报 `aria2c RPC 启动超时` |
| URL / tracker DNS | 5 秒 | 地址解析超时 |
| aria2 状态对账 | 30 秒 | 检查无主 GID |
| peers 前端刷新 | 2 秒 | UI 轮询，不是超时 |
| 下载队列等待 | 无 | 可以一直排队 |
| 上游代理连接/读取 | 无独立超时 | 受整体超时约束 |

## 7. 没有独立超时的情况

```text
下载队列等待
BT active 但 0 peers
BT 长时间 0 B/s
上游代理连接/读取
HTTP 无 Content-Length 的总大小未知
```

这些主要受：

```text
downloadTimeoutSeconds（默认 30 天）
```

约束。

## 8. 暂停与恢复

```text
暂停：pausedAt = now
继续：startedAt += 暂停时长
继续：btMetadataSince += 暂停时长
```

效果：

- 暂停不计入整体下载超时
- 暂停不计入 BT metadata 等待
- 服务重启不会恢复暂停任务，按服务重启失败规则处理

## 9. 相关清理

超时失败后会触发：

```text
forceRemove aria2 GID
删除 <tempDir>/downloads/<shortTaskId>
清空 residualPaths
```

清理失败时保留残留，交给缓存清理。

详见 `docs/CLEANUP_MECHANISMS.md`。

## 10. 已知限制

- 远端如果保存过旧底层配置，页面会显示旧值，需要重新确认并保存
- `addUri` 单次失败可能直接让任务失败
- aria2 自身 60 秒网络超时仍可能终止慢响应任务
- BT 长时间 active/0 peers 不会触发 metadata 超时
- 整体超时最大 90 天
- 服务重启会结束任务，不自动续传

## 11. 发布前检查

确认底层配置：

```text
离线下载最大运行时间
aria2 RPC 超时
BT metadata 等待
```

确认服务：

```text
1250 / 8686 可访问
```

确认没有遗留进程：

```powershell
Get-Process aria2c,7za,7z,clamscan,clamdscan -ErrorAction SilentlyContinue
```
