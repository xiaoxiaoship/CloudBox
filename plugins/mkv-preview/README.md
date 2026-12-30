# mkv-preview

CloudBox 的 MKV 在线预览插件。它通过宿主的安全文件桥读取用户网盘中的文件，不在插件中接收宿主机绝对路径。

## 预览流程

1. 用户点击 `.mkv` 文件，核心 `PreviewModal` 优先打开已启用插件的 `/preview` iframe。
2. `/preview` 返回本地化播放器页面，页面请求 `GET /api/plugins/mkv-preview/prepare?path=...` 创建一个后台转码任务，立即返回 `jobId`。
3. 插件通过 `ctx.file.preparePreview(user.id, path)` 请求宿主：
   - 宿主走现有 `FileService.inspectFile` / `safePath` 校验，限制到当前用户网盘根目录
   - 仅把同盘 hardlink（不可用时复制）放到插件私有 storage，插件只拿到相对路径
4. 插件调用 `ffprobe` 检测编码：
   - H.264 视频 + AAC 音频：`-c copy -movflags +faststart` 无损转封装为 MP4
   - 其他编码：默认在服务器端转码为 H.264/AAC；管理员可通过 `allowTranscode` 关闭转码
5. 前端 `<video controls>` 播放 MP4；流走宿主的单段 Range 响应，支持暂停和拖动进度条。
6. 页面用 `GET /api/plugins/mkv-preview/status?jobId=...` 轮询任务状态；任务完成后才把 MP4 地址交给播放器。单个 HTTP 请求不会等待完整转码，因此不会撞上插件代理默认 15 秒请求超时。
7. 下载按钮通过现有临时分享接口提供原 MKV 下载，不暴露宿主机路径。

## 权限

manifest 声明最小 Scope：

```json
"scopes": ["file.preview"]
```

插件管理页需要授予该 Scope。未授权时 `ctx.file.preparePreview` 会被宿主拒绝。

## 依赖

服务器 PATH 中需要能找到 `ffmpeg` 和 `ffprobe`（Windows 默认回退检查 `C:\Tools\ffmpeg\`）。也可以在插件配置里填写绝对路径或命令名。

## 配置

- `ffmpegPath`：默认 `ffmpeg`
- `ffprobePath`：默认 `ffprobe`
- `allowTranscode`：默认 `true`（关闭后 H.265/FLAC 返回“不支持”提示）
- `maxConcurrent`：默认 `1`，插件进程内排队，避免多个 MKV 同时打满 CPU

## 缓存

- 转封装输出在插件私有 `previews/`，有效期约 1 小时
- 单个预览源文件上限 16 GiB
- 源 material 在任务结束后立即删除，异常遗留由定时清理和 CloudBox“清理资源缓存”兜底
- 前端预览 token 与用户 ID 绑定，30 分钟后需要重新打开

## 插件平台新增能力

当前 CloudBox 的通用插件文件桥原本只有 UTF-8 文本读取，无法承载 MKV 二进制、Range 或 ffmpeg 输入。本插件配套增加了**插件运行时能力**，未修改 `FileService`、下载器或原有 MP4/WebM 预览逻辑：

- manifest `binaryPreviews`：这些预览扩展名不走宿主 UTF-8 预读
- Scope `file.preview`
- 宿主桥 `ctx.file.preparePreview(userId, path)`
- 插件路由返回私有文件描述符 `{ __cloudboxFile: "previews/xxx.mp4", mime: "video/mp4" }`，由宿主复用 `sendInline()` 的 Range 流式实现
- `clearResourceCache()` 同时清理旧的插件预览缓存
