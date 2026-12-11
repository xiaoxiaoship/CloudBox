# 服务器网络 ACL 记录（Hyper-V，实际执行版）

> 记录时间：2026-11-29
> 主机：`WIN-LQTQRA6N6SM`
> VM：`网盘`（VMId `ee18a2c8-7f2e-4b27-97f6-629bcd7637b2`）
> 网卡：`网络适配器`
> 虚拟交换机：`新建虚拟交换机`
>
> 本文件记录的是**实际执行结果**，不是最初计划脚本。

## 实际生效的 ACL

| 权重 | 动作 | 方向 | LocalPort | RemoteIPAddress | RemotePort | Protocol | Stateful |
|---:|---|---|---:|---|---|---|---|
| 20 | Allow | Outbound | 22 | ANY | ANY | TCP | False |
| 21 | Allow | Outbound | 8686 | ANY | ANY | TCP | False |
| 22 | Allow | Outbound | 1250 | ANY | ANY | TCP | False |
| 23 | Allow | Outbound | 6185 | ANY | ANY | TCP | False |
| 10 | Deny | Outbound | ANY | 10.0.0.0/8 | ANY | ANY | False |
| 11 | Deny | Outbound | ANY | 172.16.0.0/12 | ANY | ANY | False |
| 12 | Deny | Outbound | ANY | 192.168.0.0/16 | ANY | ANY | False |

`Get-VMNetworkAdapterExtendedAcl -VMName "网盘"` 当前至少会显示这些规则；其中 22 端口规则已实际验证存在。

## 必须注意：这批规则和最初意图不一致

最初想限制“服务器主动访问内网的目标端口”，但实际命令用了：

```powershell
-LocalPort 22
-LocalPort 8686
-LocalPort 1250
-LocalPort 6185
```

**Outbound 方向的 `LocalPort` 是本机源端口，不是目标端口。**

因此这 4 条 Allow **不会**放行“访问远程 192.168.x.x 的 8686/1250/6185”：

- 访问远端 `192.168.3.178:8686` 时，本机源端口是随机端口，命中不了 `LocalPort 8686`
- 相反，只允许“本机源端口刚好是 8686”的出站连接
- 三条 Deny 又覆盖了所有 10/8、172.16/12、192.168/16 目标

**直接影响：** AstrBot 访问 CloudBox 的 `https://192.168.3.178:8686` 很可能被 192.168/16 的 Deny 拦住；当前 ACL 并没有真正放行这个目标。

## 执行中失败/未生效的规则

| 命令 | 结果 |
|---|---|
| `-Stateful $true -Weight 1` | 失败 `0x80070057`，没有状态化回包规则 |
| 初始 `-RemotePort 8686 -Weight 20` | 失败 `0x800700B7`（文件已存在/重复） |
| 初始 `-RemotePort 1250 -Weight 20` | 失败 `0x800700B7` |
| `-RemoteIPAddress "10/8,172.16/12,192.168/16" -Weight 10` | 失败 `0x80070057`，后拆成三条 Deny |
| `Remove-VMNetworkAdapterExtendedAcl -VMName "网盘"` | 因缺少 `Weight` 参数进入交互提示 |
| `Remove-VMNetworkAdapterExtendedAcl ... -All` | 该版本没有 `-All` 参数 |

## 如果目标是“允许访问远端指定端口”

应使用 `RemotePort`，而不是 `LocalPort`，例如：

```powershell
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" `
  -RemotePort 8686 -Protocol TCP -Weight 30
```

同时要保留高于 Deny 权重的 Allow；当前 Deny 权重为 10/11/12，Allow 至少应高于对应 Deny。若需要状态化回包，先修复 `-Stateful $true` 的参数错误，或明确使用双向规则。

## 检查与清理

```powershell
Get-VMNetworkAdapterExtendedAcl -VMName "网盘"
```

删除规则时必须带权重/方向等标识；不要使用不存在的 `-All`。例如：

```powershell
Remove-VMNetworkAdapterExtendedAcl -VMName "网盘" -Direction Outbound -Weight 20 -Confirm:$false
```

## 记住的边界

- 这是 Hyper-V 主机上的 VM 网卡出站 ACL，不是 Windows 防火墙，也不是入站 ACL。
- 外部访问 6185/1250/8686 的入站是否可达，不由这批规则决定。
- 公网出站未被 Deny 私网规则覆盖；但 `Stateful=False` 时回包行为需额外验证。
- 排查 AstrBot 连不上 CloudBox 时，先看 `RemotePort` 是否真的放行，而不是只看 `LocalPort`。
- 不要重复执行最初的组合脚本；当前已存在部分规则，重复执行会再次出现 `0x800700B7`。

## 2026-12-05 追加：DHCP Guard、Router Guard、IPv6 出站 Deny

在宿主机 `WIN-LQTQRA6N6SM` 上对 VM `网盘` 追加了以下设置。以下为本次实际执行结果。

### 已成功的设置

```powershell
Set-VMNetworkAdapter -VMName "网盘" -DhcpGuard On
Set-VMNetworkAdapter -VMName "网盘" -RouterGuard On
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Deny -Direction Outbound `
  -RemoteIPAddress "::/0" -Weight 9
```

结果：

| 项目 | 状态 | 作用 |
|---|---|---|
| `DhcpGuard` | On | 阻止 VM 向网络发送 DHCP 响应，避免伪造 DHCP 服务器 |
| `RouterGuard` | On | 阻止 VM 发送路由器通告/冒充路由器 |
| IPv6 Outbound Deny `::/0` | 已添加，Weight 9 | 阻止 VM 发起 IPv6 出站，覆盖 ULA、链路本地和公网 IPv6 |

### 失败的重复规则

```powershell
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Deny -Direction Outbound `
  -RemoteIPAddress "::/0" -Weight 10
```

结果：

```text
Add-VMNetworkAdapterExtendedAcl : 操作失败。
在交换机“新建虚拟交换机”上应用交换机端口设置
“Ethernet Switch Port Extended ACL Settings”时失败:
当文件已存在时，无法创建该文件。 (0x800700B7)。
```

原因：同一 `::/0` 规则已存在，重复添加触发 Hyper-V 的重复规则错误。随后改用 `Weight 9` 添加成功。

### 当前 IPv6 规则

| 权重 | 动作 | 方向 | RemoteIPAddress | Protocol |
|---:|---|---|---|---|
| 9 | Deny | Outbound | `::/0` | ANY |

### 注意

- `Weight 9` 比现有 IPv4 私网 Deny 的 10/11/12 更高优先级。
- 这条规则是**出站 IPv6 全拒绝**，不是只拒绝私网 IPv6。
- `DhcpGuard` / `RouterGuard` 是 VM 网卡安全设置，不属于 Extended ACL。
- 仍需用 `Get-VMNetworkAdapterExtendedAcl -VMName "网盘"` 确认实际规则列表。
- 入站 IPv6 是否可达不由这条出站规则决定。
