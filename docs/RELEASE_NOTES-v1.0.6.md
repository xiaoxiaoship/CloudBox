# CloudBox v1.0.6 发布说明

v1.0.6 是 1.0.5 之后的界面与体验修订版，不改变数据库结构，不包含破坏性插件 API 变更。

## 管理端

- 修复“管理会话”刷新/全部注销按钮显示原始 `t('...')` 文本的问题
- 修复数据库备份、日志导出提示乱码和模板字符串未解析
- “功能控制”重新排序：新用户默认配额、预览设置、功能使用状态置顶
- 高级模式默认不再包含改名/头像频率限制
- 管理概览流量按服务器视角统计：上传为服务器发出，下载为服务器接收
- 站点托管弹窗修复浅色模式部分区域仍为深色的问题
- “更新-关于”恢复原有开源致谢结构

## 用户 Web

- 任务队列显示预计剩余时间
- 音乐播放器改为底部居中，播放列表同步居中
- 音乐播放器显示时，任务队列入口和窗口自动上移，避免遮挡
- 头像右下角增加铅笔修改图标
- 访客页和用户 Web 登录页补充语言、主题切换
- 移除访客模式弹窗底部多余说明文字

## 管理登录与访客页

- 管理登录页右上角新增：
  - 中文 / English
  - 浅色 / 深色 / 跟随系统
- 访客页顶部新增同样的语言与主题控件
- Admin 登录浅色主题增加对应背景

## 离线下载

- peers 查询改为单次长超时，默认 300 秒，不再做 5 次重试
- 用户 Web peers 查询保留单飞锁，避免请求叠加
- 相关超时继续支持底层设置

## 文档

- README、架构、配置指南、插件 API 版本更新到 1.0.6
- 新增本发布说明
- 离线下载、清理、更新导入等文档继续随包提供

## 验证

```text
TypeScript typecheck: pass
Automated tests: 212 pass / 0 fail
```

---

# CloudBox v1.0.6 Release Notes

v1.0.6 is a UI and UX revision after 1.0.5. It does not change the database schema and has no breaking plugin API changes.

## Admin

- Fixed raw `t('...')` labels on the admin-session refresh/revoke-all buttons
- Fixed garbled database-backup and log-export notifications
- Reordered Feature Controls: default quota, preview settings and feature usage are now first
- Advanced mode no longer includes default rename/avatar rate limits
- Dashboard traffic now uses server-side direction: upload is server egress, download is server ingress
- Fixed static-hosting dialog areas that remained dark in light mode
- Restored the original credits layout under Update / About

## User Web

- Task queue rows show estimated remaining time
- Audio player is centered at the bottom; playlist is centered too
- Task queue entry/window automatically moves above the audio player while it is visible
- Added a pencil edit affordance at the avatar's lower-right corner
- Added language and theme controls to the guest page and user login page
- Removed the extra guest-mode footnote

## Admin login and guest page

- Admin login now has:
  - Chinese / English
  - Light / Dark / System
- Guest page header has the same language and theme controls
- Added a light background for the admin login page

## Offline downloads

- Peers query now uses one long timeout, 300 seconds by default, with no 5-attempt retry
- User Web peers queries keep a single-flight guard
- Timeouts remain configurable in low-level settings

## Documentation

- README, architecture, configuration guide and plugin API now target 1.0.6
- Added these release notes
- Download, cleanup and update-import documents remain in the release package

## Verification

```text
TypeScript typecheck: pass
Automated tests: 212 pass / 0 fail
```
