# CloudBox 管理页使用指南

> 适用版本：1.0.9  
> 按管理端侧边栏从上到下的实际顺序编写。  
> 字段级细节见 [配置指南](GUI_CONFIGURATION.md)。

## 导读树

```text
CloudBox 管理端
│
├─ 0. 快速开始
│  ├─ 登录 / 初始化管理员
│  ├─ 概览开启用户 Web、确认端口
│  ├─ 用户页创建普通用户
│  ├─ 设置页完成默认配额/预览/功能
│  ├─ 网络页配置 HTTPS / DDNS / frp
│  └─ 用普通用户登录验证
│
├─ 1. 概览
│  ├─ 实时上传/下载流量
│  ├─ 在线模式与端口
│  ├─ 访问地址、局域网地址
│  └─ 用户/配额/数据目录、更新-关于
│
├─ 2. 用户
│  ├─ 发布公告
│  ├─ 新建用户、搜索、排序、批量操作
│  └─ 配额 / 重置密码 / 禁用 / IP 历史 / 删除
│
├─ 3. 文件
│  ├─ 按用户浏览目录
│  └─ 文件夹大小、预览、下载
│
├─ 4. 网络
│  ├─ 本地 Web：在线、端口、启停、定时
│  ├─ TLS 证书 / 私有 CA / mTLS
│  ├─ 访问地址与二维码
│  ├─ DDNS：服务商、域名、IPv4/6、日志、随在线启停
│  └─ frp：frps、隧道、映射、日志、随在线启停
│
├─ 5. 插件
│  ├─ 导入 / 启用 / 配置
│  ├─ Scope 授权 / 管理页
│  └─ 移除
│
└─ 6. 设置
   ├─ 顶部：恢复默认 / 导出 / 导入 / 语言
   ├─ 管理员账户：密码、用户名、空闲锁定、会话
   ├─ 安全与运行：简洁/高级、底层控制、日志缓存
   ├─ 功能控制
   │  ├─ 新用户默认配额
   │  ├─ 预览设置
   │  ├─ 功能使用状态
   │  ├─ 离线下载 / BT
   │  ├─ 用户网页自助注册
   │  ├─ 在线解压 / 文件压缩
   │  ├─ 直链分享 / 访客模式
   │  ├─ 安全查杀 / AI 服务
   │  └─ 内嵌静态托管 / 邮件通知
   └─ 系统与存储
      ├─ 缓存清理 / 数据库备份
      ├─ 数据/网盘/插件目录迁移
      └─ 开机启动/托盘、运行日志、审计日志
```

## 快速开始

第一次使用按下面顺序完成即可：

1. **登录管理端**
   - Electron：启动 CloudBox，完成首次管理员向导。
   - Web 管理：打开 `http://<服务器IP>:1250/setup?token=...`，用服务日志里的 token 创建管理员，再登录 1250。
2. **概览页开启用户 Web**
   - 打开“在线模式”。
   - 确认监听端口，默认 `8686`。
   - 复制页面上的访问地址。
3. **用户页创建普通用户**
   - 填写用户名、密码、容量配额。
   - 用户拿到地址后即可登录用户 Web。
4. **设置页完成基础配置**
   - 功能控制 → 新用户默认配额、预览设置、功能使用状态。
   - 按需开启离线下载、解压、压缩、分享、访客、查杀、AI、静态托管、邮件。
5. **网络页配置外部访问（可选）**
   - HTTPS：TLS 证书 / 私有 CA。
   - 动态域名：DDNS。
   - 内网穿透：frp。
   - 固定 IP 或已开 frp 时通常不需要 DDNS。
6. **验证**
   - 用普通用户登录用户 Web。
   - 上传一个文件，预览、下载、分享或创建访客链接。
7. **收尾**
   - 设置页配置数据库备份、缓存清理。
   - 需要时导入/导出配置。

---

## 1. 概览

侧边栏第一项。

### 实时流量

- 上传：服务器发出的流量。
- 下载：服务器接收的流量。
- 曲线每秒刷新，用于判断当前是否有传输。
- 曲线数据由服务端每秒采样并临时保存在内存中，保留最近约 2 分钟；刷新、重新打开管理端或切换页面不会从头生成，服务重启后清空。
- 统计口径包含用户 Web/WebDAV 的 HTTP 请求和响应正文、aria2 离线下载与做种增量，以及插件通过 `ctx.traffic.report` 上报的流量；实时流速按插件上报的总量计入，不区分主程序/插件。
- 曲线左侧纵轴显示当前窗口的最大流速及分段刻度；底部累计值表示“自上次启动服务以来”的累计，服务重启后归零。

### 每日流量

- 位于实时流量下方，可按日期切换查看当天 24 小时柱状图，默认显示今天。
- 数据由服务端 SQLite 表 `traffic_hourly` 持久化，按小时保存；服务重启不会丢失。
- 图表底部显示当日流量中“内网网段”和“公网网段”的合计；主程序 HTTP 按请求 `req.ip` 分类，离线下载器默认归入公网；插件通过 `ctx.traffic.report` 的可选 `internalUploadedBytes` / `internalDownloadedBytes` 上报内网部分，未提供时默认归入公网。
- 当日流量每 5 秒自动刷新，刷新时不会显示 Loading；历史日期只在切换日期时加载。
- 底部显示累计上传/下载量，右侧“详细信息”打开弹窗，可查看当日和累计的内网/公网、来自插件流量、分享流量、frp 流量。内网/公网并排显示两个数值：白色来自主程序，灰色来自插件汇报，底部附颜色说明。分享流量包含直链分享、访客和 WebDAV 访问流量；分享流量和 frp 是独立维度，可能与内网/公网流量重叠；累计值按当前保留的每日流量行计算。
- 历史数据在来源分类迁移之前默认归入公网；迁移后的新流量按实际来源分类。
- 升级前已经持久化的每日流量行没有插件来源字段，无法回溯拆分，仍计入主程序；从本次迁移后的新上报开始单独统计插件流量。
- 每日流量使用 `clearResourceCache()` 清理入口，保留期由“底层安全控制 → 每日流量保留天数（0=永久）”配置；默认永久保留，只有设置大于 0 天才按天数删除过期小时桶。审计日志另有“底层安全控制 → 审计日志保留天数（0=永久）”，默认 30 天，且仍受 `maxLogSizeMB` 大小上限裁剪；流量图与任务队列的 `taskRetentionHours`（默认 48 小时）无关。

### CPU / RAM / 磁盘使用情况

- 位于每日流量下方，CPU、RAM、磁盘读写速率、磁盘活动时间四个图表按两行两列排列，整体宽度与每日流量图一致。
- 服务端每秒采样一次，页面显示最近 30 秒；服务器内存保留最近 1 分钟，仅保留在内存中，服务重启后清空。
- CPU 卡片在占用百分比左侧显示当前 CPU 频率；频率与 CPU 使用率在同一次每秒采样中写入同一个 1 分钟内存历史。频率取操作系统报告的各逻辑核心速度平均值，部分平台可能报告基础/标称频率而非实时加速频率；无法取得时显示 `-`。
- 显示当前 CPU 使用率、RAM 已用/总量、磁盘读/写速率和 `% Disk Time` 活动时间。
- Windows 磁盘指标由服务端常驻 `typeperf` 读取 `PhysicalDisk(_Total)` 的读/写字节每秒及 `% Disk Time`；非 Windows 环境磁盘值为 0。
- 硬件告警：CPU、内存或磁盘活动时间按最近 60 秒平均占用判断，达到阈值并持续指定时间后发出 `resource.alert`。在“邮件通知”勾选“本地资源告警”后，邮件会附带设备主机名、操作系统、CPU 型号/核心数、物理内存总量和当前占用。阈值与持续时间在“底层安全控制 → 硬件告警”配置，默认 90% / 90% / 90%、持续 300 秒。

### 本地 Web 服务

- **在线模式开关**：开启后用户 Web 才开始监听端口。
- **端口**：1024–65535，不能使用 1250。
- **修改端口**：服务运行中会提示重启；失败会回滚。
- **访问地址**：显示 localhost 和局域网地址，可直接复制。
- 未开启在线模式时，地址区会提示先开启。

### 统计卡片

- 在线客户端数。
- 普通用户数。
- 已用空间 / 总配额。
- 数据目录路径。

### 更新与关于

右上角“更新-关于”可检查更新、手动导入更新包、查看版本与开源致谢。

---

## 2. 用户

### 发布公告

- 选择公开范围：全部公开 / 指定用户。
- 填写公告内容并发布。
- 用户登录后可在用户 Web 看到公告。

### 用户账户

- **新建用户**：用户名、密码、容量配额。
  - 配额为空或 0 表示不限制。
- **搜索**：按用户名或 ID。
- **排序**：点击用户、状态、配额、已用、最近登录、IP 表头切换升降序。
- **批量处理**：勾选多个用户后批量启用/禁用/删除。

### 单个用户操作

- **调整配额**：新配额低于已用空间时不会删除文件，但用户无法继续上传。
- **重置密码**：该用户所有会话立即失效。
- **禁用/启用**：禁用后无法登录。
- **安全模式**：开启后该用户只能预览和下载；用户 Web 页眉显示“受限访问”，管理员已启用的用户功能仍会在用户设置中列出，但入口与账号资料均不可修改。
- **IP 历史**：查看最近登录来源。
- **删除用户**：
  - 可选择同时删除该用户全部文件。
  - 不勾选时只删除账户，目录保留在磁盘。

---

## 3. 文件

管理员文件页是**只读管理视图**，用于排障和检查用户文件。

- 按用户进入文件目录。
- 查看文件夹大小、修改时间。
- 预览图片、视频、音频、PDF、Office、文本。
- 下载文件。
- 可搜索和排序。
- 不提供管理员直接改用户文件内容的上传/删除入口；日常文件操作由用户在自己的用户 Web 完成。

---

## 4. 网络

### 4.1 本地 Web 服务

- 在线模式开关。
- 监听端口。
- 启动/停止/重启。
- 定时启停（如设置工作时间段）。
- 定时开关切换后立即保存；定时任务只在进入或离开设定时间窗口时自动启停在线模式，窗口内手动切换的在线状态不会被自动覆盖。
- 自动启动/托盘相关选项在桌面版设置中。

### 4.2 TLS 证书

- 导入证书 `.crt/.pem/.cer`。
- 导入私钥 `.key/.pem`。
- 查看当前证书主题、签发者、有效期、指纹。
- 开启 HTTPS 后，用户 Web 使用 `https://`。
- **私有 CA**：
  - 创建私有 CA。
  - 安装到系统信任库。
  - 签发服务器证书。
  - 可选 mTLS 和客户端证书导出。
  - 卸载只移除系统信任，不删除 CA 文件。

### 4.3 访问地址与二维码

- 显示当前协议、端口、局域网 URL。
- 生成二维码，方便手机访问。
- 只显示可访问地址；离线时不生成。

### 4.4 动态域名解析（DDNS）

位于 frp 上方。

- 服务商：阿里云、腾讯云、Cloudflare、华为云。
- AccessKey ID / SecretId 或 Cloudflare API Token。
- AccessKey Secret / SecretKey。
- 解析域名，例如 `pan.example.com`。
- IPv4 / IPv6 开关。
- TTL，默认 600。
- 按钮：
  - 启动 / 停止 / 重启。
  - 保存配置；运行中显示“保存配置并热重载”。
- **DDNS 启停与 Web 服务启停同步**：
  - 默认关闭。
  - 开启后，用户 Web 在线时启动，离线时停止。
- 运行日志：ddns-go 输出与自动重启记录。
- 提示：已开 frp 或已有固定公网 IP 时一般不需要 DDNS。
- ddns-go WebUI 只监听 `127.0.0.1` 随机端口；管理员可通过“打开 ddns-go 引擎页面”进入受保护代理页。

### 4.5 frp 内网穿透

- frps 地址、端口。
- token（可留空）、用户令牌 user。
- 代理名。
- 隧道类型：TCP / HTTP / HTTPS。
- TCP 需要公网映射端口。
- HTTP/HTTPS 需要自定义域名。
- PROXY Protocol v2、健康检查 tcpMux。
- 启动 / 停止 / 重启。
- “frp 启停与 Web 服务启停同步”复选框。
- 运行日志和配置文件路径。
- **管理 Web 1250 不要映射 frp，只映射用户 Web。**

---

## 5. 插件

- **导入插件**：选择插件 ZIP 或目录（GUI）。
- **启用/禁用**：控制插件是否加载。
- **配置**：打开插件自己的设置页。
- **权限/Scope**：授权插件访问用户、文件、下载等能力。
- **管理页面**：部分插件提供独立管理页。
- **移除**：卸载插件文件。
- **Web 接管/主题**：在插件权限允许时生效。
- 插件运行在独立子进程；安装前确认来源可信。

---

## 6. 设置

设置页从上到下分为以下区域。

### 6.1 顶部操作

- **恢复默认**：重置安全、查杀、权限、邮件、资源配布等配置；不删除用户、文件和数据库。
- **导出配置**：导出当前配置 JSON。
- **导入配置**：导入 JSON；跨版本字段会按当前版本兼容。
- 右上角语言切换。

### 6.2 快速开始提示

显示推荐顺序：网络 → 用户 → 权限 → 备份。

### 6.3 管理员账户

- **修改密码**：需要当前密码。
- **管理员用户名**：修改登录名；已有文件不受影响。
- **管理员 GUI 空闲锁定**：无操作超时后退出管理界面。
- **管理会话**：
  - 查看有效会话、IP、设备、最后活动、到期时间。
  - 刷新。
  - 全部注销。

### 6.4 安全与运行

- **简洁模式**：账号锁定、IP 限流、注册上限等基础设置。
- **高级模式**：
  - 登录失败、并发会话、API 泛洪、注册量等策略。
  - 功能限制、封禁时长、作用域。
  - IP/账户黑白名单。
- **底层安全控制**：
  - 下载/RPC/BT/DDNS 相关超时等。
  - 单条下载 URL 最大长度、磁力 Tracker 上限。
  - 防吸血开关、单任务上传限速、做种分享率、Peer 行为阈值。
  - `ipfilter.dat` 导入和最近自动阻断记录。
  - 文件、压缩、解压、插件资源上限。
  - 代理、TLS、请求头/请求超时。
- **本地资源与日志**：
  - 运行日志、审计日志。
  - 清理缓存、删除日志。
  - 日志大小上限。

### 6.5 功能控制

当前顺序：

1. **新用户默认配额**：新建普通用户未单独指定配额时使用。
2. **预览设置**：图片、视频、PDF、Office、音频、压缩包预览。
3. **功能使用状态**：查看解压/压缩/查杀当前用户、运行、排队、暂停数量。
4. **离线下载 / BT**：
   - 总开关。
   - 连接数、限速、并发、Peer 数。
   - 整体下载超时、RPC 超时、BT metadata 等待、peers 超时。
   - 附加 Tracker：仅管理员可见，每行一个，仅当磁力链接没有可用 tracker 时追加；最多 10 个，仅 http/https/udp。
   - 保存后运行中热重载。
   - 用户 Web 单条下载 URL 最多 65,536 字符；磁力链接只保留前 30 个 tracker。
5. **用户网页自助注册**：开放注册、注册频率。
6. **在线解压**：用户解压权限。
7. **文件压缩**：用户压缩权限。
8. **直链分享**：直链分享开关、地址模式、独立公网基础地址。
9. **访客模式**：访客链接开关、地址模式、独立基础地址。
10. **安全查杀**：本地 ClamAV / VirusTotal、API Key、大小上限；支持对文件夹递归查杀并逐文件记录结果。
11. **AI 服务**：总开关、管理员共享/用户自填、Base URL、模型、Key、每日限额。
12. **内嵌静态托管**：
    - 总开关。
    - 自动/公网模式。
    - 自动模式可填自定义泛域名；留空使用 `/host/<用户名>/`。
    - 公网模式填固定基础地址。
    - 主题/证书提示见页面说明。
13. **邮件通知**：SMTP、发件人、收件人、事件开关、测试邮件。

### 6.6 系统与存储

- **缓存清理**：间隔小时数、立即清理、清除资源缓存。
- **数据库备份**：生成 SQLite 备份并下载/保存。
- **数据/网盘/插件目录迁移**：
  - Web 版输入绝对路径。
  - GUI 可使用原生选择器。
  - 迁移完成后的旧目录处理按页面提示执行。
- **开机启动/托盘（桌面版）**。
- **运行日志**、**审计日志**。

### 6.7 主题与关于

- 浅色 / 深色 / 跟随系统。
- 中文 / English。
- 更新检查、手动导入更新包、版本和第三方致谢。

---

## 7. 常见操作顺序

### 新建一个普通用户并让其使用

1. 用户页 → 新建用户。
2. 设置配额和初始密码。
3. 概览页确认在线模式和访问地址。
4. 把用户 Web 地址、用户名、密码交给用户。
5. 用户登录后可上传和管理自己的文件。

### 开放公网访问

1. 网络页确认用户 Web 在线。
2. 配置 HTTPS 证书（推荐）。
3. 选择 DDNS 或 frp，一般不要同时开。
4. 只映射用户 Web 端口，不映射 1250。
5. 用手机/外网访问验证。

### 出问题先看哪里

- **用户打不开**：概览在线状态、端口、防火墙、访问地址。
- **HTTPS 报错**：网络 → TLS 证书有效期/域名。
- **公网访问失败**：frp/DDNS 状态与日志。
- **管理端被拒绝**：管理 Web 内网限制、IP 黑名单。
- **任务卡住**：设置 → 功能使用状态、离线下载日志、底层超时。

---

# CloudBox Admin Usage Guide

> Applies to 1.0.9  
> Follows the sidebar order. Field-level details: [Configuration Guide](GUI_CONFIGURATION.md).

## Guide tree

```text
CloudBox Admin
│
├─ 0. Quick start
│  ├─ Sign in / create the administrator
│  ├─ Enable user Web and confirm the port
│  ├─ Create a normal user
│  ├─ Set quota, previews and features
│  ├─ Configure HTTPS / DDNS / frp
│  └─ Verify with a normal user
│
├─ 1. Dashboard
│  ├─ Real-time upload/download traffic
│  ├─ Online mode and port
│  └─ Access URLs, users/quota, data dir, Update/About
│
├─ 2. Users
│  ├─ Announcements
│  ├─ Create/search/sort/batch actions
│  └─ Quota / reset password / disable / IP history / delete
│
├─ 3. Files
│  └─ Read-only browsing, folder size, preview, download
│
├─ 4. Network
│  ├─ Local Web: online, port, start/stop, schedule
│  ├─ TLS / private CA / mTLS
│  ├─ Access URLs and QR code
│  ├─ DDNS: provider, domain, IPv4/6, logs, online-mode sync
│  └─ frp: frps, tunnel, mapping, logs, online-mode sync
│
├─ 5. Plugins
│  └─ Import / enable / configure / scopes / admin page / remove
│
└─ 6. Settings
   ├─ Top: restore defaults / export / import / language
   ├─ Admin account: password, username, idle lock, sessions
   ├─ Security/runtime: simple/advanced, lower-level, logs/cache
   ├─ Feature Controls
   │  ├─ Default quota
   │  ├─ Preview settings
   │  ├─ Feature usage
   │  ├─ Offline download / BT
   │  ├─ Self-registration
   │  ├─ Extraction / compression
   │  ├─ Direct share / guest mode
   │  ├─ Scanning / AI
   │  └─ Static hosting / email
   └─ System and storage
      ├─ Cache cleanup / database backup
      ├─ Data/storage/plugin directory migration
      └─ Startup/tray, runtime logs, audit logs
```

## Quick start

1. **Sign in**: complete GUI setup, or open the Web Admin `/setup?token=...` URL and create the administrator.
2. **Dashboard**: enable user Web online mode, confirm the port (default 8686), copy an access URL.
3. **Users**: create a normal user with username, password and quota.
4. **Settings**: set default quota, previews and the features you need.
5. **Network (optional)**: TLS/HTTPS, DDNS, frp.
6. **Verify**: sign in to the user Web and test upload, preview, download and share.
7. **Finish**: configure database backup and cache cleanup.

## Pages in sidebar order

### 1. Dashboard

- Real-time server upload/download traffic (HTTP request/response bodies including WebDAV, aria2 download/seed deltas, and plugin-reported traffic), sampled every second with a left-side rate axis; the cumulative total is since the latest service start.
- Daily traffic chart below real-time traffic: date switching, 24 hourly buckets persisted in SQLite, and a footer splitting today's traffic into private-network and public-network bytes. Downloader/plugin-reported traffic without a client IP is classified as public. Traffic retention is configured by the low-level security setting `trafficRetentionDays` (default 0 = keep forever); when greater than 0, `clearResourceCache()` removes rows older than that many days. Audit log retention is configured separately by `auditRetentionDays` (default 30; 0 = keep forever) and is still subject to the `maxLogSizeMB` size cap.
- CPU / RAM usage cards below daily traffic: side-by-side 30-second charts from 1-second server-side samples; the server keeps a 1-minute in-memory window.
- The CPU card shows the current CPU frequency to the left of the usage percentage. Frequency is sampled in the same 1-second resource point and stored in the same 1-minute in-memory history; it is the average MHz reported by the OS for the logical cores. Some platforms may report base/nominal rather than live boosted clocks, and `-` is shown when unavailable.
- Hardware alerts evaluate the 60-second average CPU, memory and disk activity against configurable thresholds (default 90% for 300 seconds). Once “Local resource alert” is enabled under Email notifications, alerts include the device hostname, OS, CPU model/cores, total physical memory and current usage.
- User Web online switch and port.
- Local and LAN access URLs.
- Online clients, normal users, used/quota, data directory.
- Update / About.

### 2. Users

- Publish announcements to all or selected users.
- Create users with quota; empty/0 means unlimited.
- Search, sort, batch enable/disable/delete.
- Adjust quota, reset password (invalidates sessions), disable, inspect IP history, delete account with or without files.
- **Security mode**: users can only preview and download. Their Web header shows “Restricted access”, and features enabled by the administrator remain listed in user settings while all modification controls are disabled.

### 3. Files

- Read-only admin file browser per user.
- Folder size, previews, download, search and sort.
- File changes are performed by users in their own Web.

### 4. Network

- **Local Web service**: online switch, port, start/stop/restart, schedule. Toggling the schedule saves immediately; the scheduler only acts at time-window transitions, so a manual online/offline change inside a window is not overridden.
- **TLS**: import certificate/key, inspect validity, private CA, mTLS, client certificate.
- **Access URLs and QR**: LAN URLs and QR generation.
- **DDNS**: Aliyun/Tencent/Cloudflare/Huawei Cloud, credentials, domain, IPv4/IPv6, TTL, start/stop/restart, logs, online-mode sync.
- **frp**: frps address/port, token/user, proxy name, tunnel type, remote port/domain, PROXY Protocol v2, tcpMux, logs and online-mode sync.
- Never map admin port 1250 through frp.

### 5. Plugins

- Import ZIP/folder, enable/disable, configure, grant scopes, open admin page, remove.
- Plugins run in a separate process; verify their source.

### 6. Settings

Top actions: restore defaults, export/import configuration, language.

Sections in order:

1. Quick-start hints.
2. Admin account: password, username, GUI idle lock, admin sessions.
3. Security/runtime: simple/advanced mode, lower-level limits, logs/cache.
4. Feature Controls: default quota, previews, usage status, offline download/BT, registration, extraction, compression, direct share, guest mode, scanning, AI, static hosting, email. Admin-only extra trackers are appended only to magnets with no usable tracker.
5. System and storage: cache cleanup, database backup, directory migration, startup/tray, logs.
6. Theme and About.

## Common flows

### Add a normal user

Users → create → set quota/password → Dashboard confirm online/URL → give the user the URL and credentials.

### Public access

Network → online → TLS/HTTPS → choose DDNS or frp (not both) → expose only the user Web port → verify externally.

### Troubleshooting

- User Web unreachable: online state, port, firewall, URL.
- HTTPS error: certificate validity/domain.
- Public access: DDNS/frp status and logs.
- Admin access denied: intranet-only or IP deny list.
- Stuck tasks: feature usage, offline-download logs, lower-level timeout settings.
