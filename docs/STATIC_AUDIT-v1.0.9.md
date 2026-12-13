# CloudBox v1.0.9 静态审计

> 审计日期：2026-12-13  
> 范围：1.0.9 源码、文档、二进制说明与发布打包

## 结论

```text
TypeScript typecheck: pass
Web typecheck: pass
Automated tests: 234 pass / 0 fail
静态密钥扫描: 未发现新增硬编码凭据
私有文档: 未进入发布 docs 包
```

## 1. 代码审计

已确认并修复：

- 防吸血启动参数曾经指向临时目录而不是导入文件：
  - 现在固定使用 `<dataDir>/downloads/ipfilter.dat`
  - 文件不存在时不再传 `--bt-peer-blocklist`
- 删除 `downloadDiskCacheBytes` 和旧引擎 `--disk-cache`
- 删除 `IPv6 DHT` 设置、UI、启动参数和 `enable-dht6`
- 清理任务恢复调试日志
- 修复暂停任务在重启时被标为失败的问题：
  - 暂停任务保持暂停
  - 旧任务重新挂到 aria2-next 后，首次继续使用完整性校验
  - 校验失败不会自动删除临时目录
- 节点表格改为固定列宽，IPv6 不再撑乱布局

关键检查：

```text
downloadDiskCacheBytes: 0 处
enable-dht6: 0 处
IPv6 DHT: 0 处
新增硬编码密码/令牌: 0 处
```

## 2. 依赖审计

`npm audit --omit=dev`：

```text
13 vulnerabilities
1 low
9 moderate
3 high
0 critical
```

已处理：

- 通过 npm override 将 `geoip-lite` 的 `ip-address` 从 5.9.4 提升到 10.7.7
- IPv4/IPv6 GeoIP 查询已重新验证

剩余 high：

| 依赖 | 说明 | 处理 |
|---|---|---|
| `exceljs` / `unzipper` / `uuid` | Office 预览依赖链 | 需要破坏性升级，未在本次强行修改 |
| `http-proxy-middleware` | 历史代理依赖链 | 需要兼容性评估，未在本次强行修改 |

剩余 high 不是本次防吸血改动新引入的；发布说明中保留该风险。

## 3. 二进制审计

```text
aria2-next 3.1.4
SHA-256: 96807543D0E7661CAA92B053E4713B74FD97FE02958B1061A49D568BD3209EA2
来源: https://github.com/AnInsomniacy/aria2-next/tree/v3.1.4
许可: GPL-2.0
说明: resources/bin/NOTICE-aria2-next.txt

aria2c 1.37.0-motrix.27
来源: https://github.com/motrixapp/aria2/tree/v1.37.0-motrix.27
许可: GPL-2.0
说明: resources/bin/NOTICE-aria2-motrix.txt
```

两个二进制均由 CloudBox 作为本机子进程启动，RPC 仅监听 127.0.0.1。

## 4. 打包内容

docs 包排除：

```text
PENTEST-REMOTE-*.md
ASTRBOT_PLUGIN_FIX.md
SERVER_NETWORK_ACL*.md
private-docs/
```

包含：

```text
README.md
RELEASE_NOTES-v1.0.9.md
PEER_BLACKLIST.md
STATIC_AUDIT-v1.0.9.md
THIRD_PARTY_NOTICES.md
docs/（除上述私有文件）
installer/
resources/bin/ 许可证与来源说明
```

## 5. 已知边界

- per-peer 上传限速：aria2-next 不提供，只能做单任务限速和 Peer 行为阻断
- BTN 黑名单包含部分中国大陆 IDC/GeoIP 大段，可能误伤同段正常 Peer
- 自动拉黑 IP 只在内存中，服务重启后清空
- 导入的 `ipfilter.dat` 持久化
- 依赖审计剩余 high 需要单独的升级任务处理
