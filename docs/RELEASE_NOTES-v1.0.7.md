# CloudBox v1.0.7 发布说明

## 动态域名解析（DDNS）

- 集成 ddns-go v6.18.2 作为独立下载引擎
- 支持阿里云、腾讯云、Cloudflare、华为云
- 原生配置界面，不使用 iframe：
  - AccessKey / Secret / API Token
  - 解析域名、IPv4/IPv6、TTL
  - 保存、启动、停止、重启、日志
- ddns-go 仅监听 `127.0.0.1` 随机端口，并强制 `notallowwanaccess: true`
- Admin 反向代理 `/api/admin/ddns/engine/*`，必须管理员登录
- 凭证加密存入 CloudBox 数据库，启动时生成 0600 的 ddns-go YAML
- 异常退出自动重启，指数退避，最多连续 5 次
- 新增 `随在线模式自动启停`，默认关闭
- 关闭 DDNS 时优雅停止进程
- 固定 IP 或已开启 frp 时提示一般不建议开启 DDNS

## 地址与设置

- 分享、访客、静态托管的基础地址拆分为独立配置，互不覆盖
- 分享创建接口修复错误使用 `hosting.mode` 的问题
- 静态托管自动模式支持可选自定义泛域名
- 泛域名请求由最前中间件重写到 `/host/<用户名>/`
- 使用 CloudBox 私有 CA + HTTPS 时自动签发并应用泛域名证书；自有证书/HTTP 跳过

## 验证

```text
TypeScript typecheck: pass
Automated tests: 215 pass / 0 fail
```

---

# CloudBox v1.0.7 Release Notes

## Dynamic DNS (DDNS)

- Integrated ddns-go v6.18.2 as a managed engine
- Aliyun, Tencent Cloud, Cloudflare and Huawei Cloud providers
- Native configuration UI, no iframe:
  - AccessKey / Secret / API Token
  - Domain, IPv4/IPv6, TTL
  - Save, start, stop, restart and logs
- ddns-go listens only on a random `127.0.0.1` port with `notallowwanaccess: true`
- Admin-authenticated reverse proxy at `/api/admin/ddns/engine/*`
- Credentials encrypted in CloudBox settings; 0600 ddns-go YAML generated at start
- Automatic restart after unexpected exit, exponential backoff, max 5 attempts
- Optional online-mode auto start/stop, disabled by default
- Graceful stop when DDNS is disabled
- Warning when frp is enabled or the server has a fixed public IP

## Addressing

- Share, guest and static-hosting base URLs are independent
- Fixed share creation incorrectly using `hosting.mode`
- Optional custom wildcard domain in static-hosting auto mode
- Wildcard requests are rewritten to `/host/<username>/` by an early middleware
- Private CA + HTTPS issues and applies a wildcard certificate automatically; HTTP/imported certificates are skipped

## Verification

```text
TypeScript typecheck: pass
Automated tests: 215 pass / 0 fail
```
