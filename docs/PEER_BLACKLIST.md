# BT Peer 黑名单

CloudBox 的防吸血模块支持导入 `ipfilter.dat` 格式的 Peer IP 黑名单。

## 已导入规则

远端当前使用：

```text
来源：PBH-BTN / BTN-Collected-Rules
文件：combine/all.txt
协议：CC BY 4.0
规则：1088 条（892 IPv4，196 IPv6）
下载日期：2026-12-13
```

来源：

- https://github.com/PBH-BTN/BTN-Collected-Rules
- https://raw.githubusercontent.com/PBH-BTN/BTN-Collected-Rules/main/combine/all.txt

该列表由 BTN 网络统计分析和维护，重点记录 BT 恶意/疑似恶意 IP 段，包含中国大陆 GeoIP 恶意段。它不是完整的反吸血方案，不能替代本地行为检测。

## 查看

管理端：

```text
设置 → 功能控制 → 离线下载 / BT → 防吸血 → 查看当前黑名单
```

- “查看当前黑名单”包含导入规则和运行中自动拉黑的 IP
- “最近自动阻断”只显示自动拉黑记录
- 自动拉黑 IP 只保存在内存，服务重启后清空
- 导入的 `ipfilter.dat` 持久化在：

```text
<数据目录>/downloads/ipfilter.dat
```

## 注意

`combine/all.txt` 包含部分中国大陆 IDC/GeoIP 段，范围可能较大。它适合 BT 反滥用，但可能误伤同一 IP 段的正常 Peer；如果发现误伤，应改用更小的规则子集，而不是把整个 `/16` 或 `/15` 段加入。

原始列表中的注释和来源头在转换成单行 ipfilter 格式时被移除；来源和许可证保存在本文件以及远端 `downloads/ipfilter.SOURCE.txt`。

## 更新

重新下载最新 `combine/all.txt`，转换为每行一个 IP/CIDR 后导入即可。不要直接删除正在使用的规则文件；导入新文件会替换当前规则并清理旧版本。
