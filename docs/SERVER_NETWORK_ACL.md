# 服务器网络 ACL 记录（Hyper-V）

> 记录时间：2026-11-29
> 作用对象：Hyper-V 虚拟机 `网盘`
> 类型：**虚拟机网卡扩展 ACL（出站）**，不是 Windows 防火墙规则。

## 当前规则

执行顺序与权重如下：

| 权重 | 动作 | 方向 | 条件 | 目的 |
|---:|---|---|---|---|
| 1 | Allow | Outbound | Stateful=true | 放行状态化回包 |
| 10 | Deny | Outbound | 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 | 默认禁止访问内网 |
| 20 | Allow | Outbound | 内网网段，TCP 22 | SSH |
| 20 | Allow | Outbound | 内网网段，TCP 8686 | CloudBox 用户 Web |
| 20 | Allow | Outbound | 内网网段，TCP 1250 | CloudBox 管理端 |
| 20 | Allow | Outbound | 内网网段，TCP 6185 | AstrBot WebUI |

完整命令：

```powershell
# 1. 清空旧规则
Remove-VMNetworkAdapterExtendedAcl -VMName "网盘" -Confirm:$false

# 2. 状态化回包
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound -Stateful $true -Weight 1

# 3. 默认拦截服务器主动访问内网
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Deny -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" -Weight 10

# 4. 内网出站端口白名单
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" `
  -RemotePort 22 -Protocol TCP -Weight 20
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" `
  -RemotePort 8686 -Protocol TCP -Weight 20
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" `
  -RemotePort 1250 -Protocol TCP -Weight 20
Add-VMNetworkAdapterExtendedAcl -VMName "网盘" -Action Allow -Direction Outbound `
  -RemoteIPAddress "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" `
  -RemotePort 6185 -Protocol TCP -Weight 20
```

## 关键理解

- 这是 **VM 出站 ACL**，不是入站规则；外部访问 6185/1250/8686 是否可达，不由此 ACL 直接决定。
- 规则 3 只拦内网私网地址；公网出站默认是放行的，所以 AstrBot 访问 `bots.qq.com`、CloudBox 访问 GitHub 等不受影响。
- 规则 1 的 `Stateful=true` 只负责已建立连接的回包，不能替代规则 4 的主动出站白名单。
- 规则 4 的权重 20 必须高于规则 3 的 10，否则会被 Deny 覆盖。
- 新增内网目的端口时，照规则 4 增加 `Allow/Outbound/Weight 20`；不要把规则 3 的 Deny 删除。
- 检查当前 ACL 用：

```powershell
Get-VMNetworkAdapterExtendedAcl -VMName "网盘"
```

不要只查 `Get-NetFirewallRule`，两者不是同一层。

## 已知边界

- AstrBot 调用 CloudBox 的 `https://192.168.3.178:8686` 走 8686 白名单。
- AstrBot WebUI 的 6185 需要从内网访问；入站放行需另行检查 Windows 防火墙/Hyper-V 主机策略。
- SSH 22 只在此处放行“从 VM 主动出站到内网 22”，不表示外部能入站 SSH。
- 如果以后新增私有服务端口（例如邮件、数据库、内部 API），必须同步补 ACL，否则表现为超时而不是连接拒绝。
