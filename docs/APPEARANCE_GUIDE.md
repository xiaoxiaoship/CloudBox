# CloudBox 外观系统开发规范

> 适用范围：管理端（含桌面 GUI 与 Web Admin）、用户 Web 和访客只读页。  
> 目的：新增页面、窗口、弹窗、浮层或外观配置时，自动继承现有主题色、UI 底色、一级/二级窗口不透明度、背景图与蒙版，避免出现“旧开关不跟随主题色”“新窗口文字也变透明”等问题。  
> 相关文档：[插件 API 外观章节](PLUGIN_API.md)、[开发与交接指南](HANDOVER.md)、[架构说明](ARCHITECTURE.md)。

## 0. 新增窗口前先看这里（TL;DR）

1. **主题色**：强调色统一用 `indigo-*` 类（`bg-indigo-600`、`bg-indigo-500`、`text-indigo-*`、`border-indigo-*`、`accent-indigo-500` 等），不要硬编码 `emerald/green` 作为控件激活色。
2. **开关**：开启态统一 `bg-indigo-500`，关闭态 `bg-neutral-700`；不要写 `bg-emerald-500`。绿色仅用于“运行中 / 在线 / 已开启”等状态徽标。
3. **管理端二级窗口**（弹窗、确认框、提示、流量详情、浮层）：
   - 优先复用 `admin/src/components/Dialog.tsx` 的 `Modal` / `ConfirmDialog`；
   - 自定义二级窗口外层加 `admin-secondary-surface`；
   - 全屏遮罩加 `admin-backdrop`；
   - 在 `#root` 内正常渲染，**不要 portal 到 body 外**，否则拿不到外层 CSS 规则。
4. **用户 Web 二级窗口**：
   - 使用 `createPortal(..., document.body)` 渲染到 `#root` 外，避免继承一级窗口的 `opacity`；
   - 外层窗口加 `user-secondary-surface`；
   - 文字、按钮、输入框不要再加 `opacity`；
   - 大段内容/图片/文本/PDF/Office/视频等需要保持完全不透明的载体使用 `.user-preview-surface`、`.user-preview-media-surface`、`.user-preview-surface-inset` 等预览表面类；这些类基于 `--user-base-*` 跟随 UI 底色，但不叠加二级窗口不透明度。
   - 账户设置等门户对话框内的输入框/只读字段使用 `.user-dialog-field`，示例代码块使用 `.user-dialog-code`；两者基于 `--user-base-*` 跟随 UI 底色并叠加二级窗口不透明度，警示框保留语义色。
5. **用户 Web / 访客页一级窗口**：不透明度由 `#root { opacity: var(--user-ui-opacity) }` 控制。新增主界面内容不要覆写 `#root` 的 `opacity`。
6. **管理端一级窗口**：表面不透明度由 `html.admin-surface-opacity` 下的 `bg-neutral-950/900` 表面类混色实现，不使用 `#root` 整体 `opacity`。新表面沿用既有 `bg-neutral-950/900` 类。
7. **背景图与蒙版**：位于 `#admin-personalization-bg-layer` / `#user-personalization-bg-layer` 绝对定位层，随页面一起滚动；对应 `*-personalization-bg`、`*-personalization-bg-next` 两个双缓冲图层与 `*-personalization-mask` 在其内部。新增全屏容器不要在 `#root` 外层加不透明底色把背景盖住。
8. **UI 底色**：管理端和用户 Web 都会覆盖 `body`/空白画布与 `#root` 内列出的表面类；新组件沿用已有表面类，不要另造硬编码背景色。
9. **新增外观字段**：必须做完整链路更新，见第 8 节检查清单。

## 0.1 统一应用入口

所有主题色、UI 底色、一级/二级不透明度、背景图、蒙版与字体的应用都集中在：

- 管理端：`admin/src/lib/personalization.ts` 的 `applyAdminPersonalization()` 与 `reapplyAdminPersonalizationBackground()`
- 用户 Web / 访客页：`web/src/lib/personalization.ts` 的 `applyUserPersonalization()` 与 `reapplyUserPersonalizationBackground()`；两个页面通过 `web/src/lib/useUserPersonalization.ts` 共享首次加载、10 秒轮询、显隐/焦点恢复和清理逻辑

新组件**不要**自行修改 `<html>` 上的 `--color-indigo-*`、`--admin-*` / `--user-*` 变量、`dataset` 或 `admin-surface-opacity` 等 class。需要新增随主题切换的样式时，扩展上述函数，并注意：

- 主题切换时 `admin/src/lib/theme.ts`、`web/src/lib/theme.ts` 会调用对应的 `reapply...Background()`；
- 自动取色是异步的，必须用 `generation` 计数丢弃过期结果；
- 自动取色的回退顺序是“当前主题背景图 → 另一主题背景图 → 当前模式手动色 → 默认色”；
- 自动取色结果按背景素材（`name` / `size` / `updatedAt` / `mimeType`）缓存，应用外观时会预取深/浅两套背景并计算取色结果。主题切换时优先同步命中缓存，避免先应用手动回退色/默认色造成闪烁；若目标主题取色尚未完成且当前颜色来自自动取色，会保留当前自动色直到新结果就绪。`accentAutoApplied` / `uiColorAutoApplied` 与缓存逻辑是防闪关键，修改时不要移除；
- 渐变对应色的自动派生复用同一轮已解析出的生效主题色，并在设置主题色后的同一同步路径中写入 CSS 变量；它不新建独立取色缓存，也不能绕过上面的 `generation` / `accentAutoApplied` 守卫，否则主题切换时会闪现旧颜色或手动色；
- 关闭个性化总开关时必须清空自定义样式，不能残留。

---

## 1. 配置字段与存储

外观配置保存在设置存储（settings）中；背景图片、字体等素材文件保存在数据目录的 `admin-personalization`。字段定义见：

- 共享类型：`../src/shared/ipcTypes.ts`（`AdminPersonalization`、`PublicPersonalization`、`AdminPersonalizationUpdate`）
- 设置默认值：`../src/core/services/settingsService.ts`
- 业务逻辑：`../src/core/services/admin/adminPersonalizationService.ts`

| 字段 | 含义 | 默认 |
| --- | --- | --- |
| `enabled` | 个性化总开关；关闭后两端立即恢复默认外观，但已保存配置保留 | `true` |
| `accentColorDark` | 深色模式主题色，`#RRGGBB` 或空字符串 | `''` |
| `accentColorLight` | 浅色模式主题色，`#RRGGBB` 或空字符串 | `''` |
| `accentColor` | **兼容别名**；读取时优先取深色主题色，其次浅色；仅旧客户端或插件兼容使用，新前端代码不要使用 | `''` |
| `accentColorAuto` | 主题色自动取色开关 | `false` |
| `opacity` | 一级窗口（主界面）表面不透明度，0.4–1 | `1` |
| `opacitySecondary` | 二级及以上窗口表面不透明度，0.4–1 | `1` |
| `uiColorDark` / `uiColorLight` | 深/浅模式 UI 底色，`#RRGGBB` 或空字符串 | `''` |
| `uiColorAuto` | UI 底色自动取色开关 | `false` |
| `gradients.auto` | 渐变对应色自动派生开关；按当前模式的 OKLCH 主题色派生一个统一颜色 | `false` |
| `gradients.colorDark` / `colorLight` | 深/浅模式统一的渐变对应色；留空时各目标使用自己的 v1.0.9 默认色 | `''` |
| `maskEnabled` | 背景蒙版开关 | `false` |
| `maskOpacity` | 蒙版不透明度，0–1 | `0.35` |
| `maskBlur` | 背景模糊度，0–40px | `8` |
| `backgroundDark` / `backgroundLight` / `font` | 素材元数据（文件名、MIME、大小、更新时间等） | 空 |

旧版单一主题色 `adminPersonalization.accentColor` 仅用于迁移读取；服务端每次更新都会把当前有效主题色写入 `accentColorDark` / `accentColorLight` 并清空旧键。**新代码只读写深/浅两个字段。**

相关接口：

- `GET /api/admin/settings/personalization`：管理端完整配置（含 Base64 素材预览）
- `POST /api/admin/settings/personalization`：保存配置
- `POST /api/admin/settings/personalization/preset`：导入示例个性化
- `POST /api/admin/settings/personalization/reset`：恢复默认（清除颜色、不透明度、蒙版、背景与字体）
- `GET /api/admin/public/personalization`：管理端登录页/启动用轻量元数据（不带 Base64）
- `GET /api/public/personalization`：用户 Web 轮询用轻量元数据
- 素材接口返回一年 `immutable` 缓存，版本变化由 `?v=updatedAt` 触发重新拉取

---

## 2. 主题色（Accent）

### 2.1 实现方式

- 主题色在服务端按深/浅分开保存：`accentColorDark`、`accentColorLight`。
- 前端在 `admin/src/lib/personalization.ts` 和 `web/src/lib/personalization.ts` 中根据当前主题选择对应颜色，并写入 `--color-indigo-50` … `--color-indigo-950`（`600` 为原始主题色，其余为派生阶梯）。
- Tailwind 的 `indigo-*` 类因此会自动跟随主题色，无需改组件代码。
- 浅色模式下管理端还有针对 `indigo` 文本/背景的专门覆盖，见 `admin/src/styles.css` 的 `html.theme-light ...` 规则。

### 2.2 组件写法

推荐使用这些主题强调类：

```tsx
// 主按钮
className="rounded-lg bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-500"

// 图标 / 链接 / 选中文本
className="text-indigo-400"
className="text-indigo-600 dark:text-indigo-300"

// 浅色高亮背景 / 边框
className="border-indigo-500/30 bg-indigo-500/10 text-indigo-200"

// 原生复选框、单选框、滑块
className="accent-indigo-500"
```

禁止：

- 用 `emerald/green` 作为按钮、开关、选中态的激活色；
- 在主题相关组件中写死 `#4f46e5` 等靛蓝值；
- 让新开关继续使用旧版 `bg-emerald-500`（已修复的预览权限等旧开关就是反例）；
- 在组件内自行计算主题色阶梯——统一依赖 `--color-indigo-*`。

### 2.3 自动取色

- 共用算法：`../src/shared/appearancePalette.ts`
  - `extractVibrantColor(pixels)`：Vibrant 风格分桶取色
  - `deriveAccentColor(hex)`：把鲜明主色约束成可读主题色（白字对比度）
  - `deriveSurfaceColor(hex, isLight)`：以 OKLCH 感知均匀模型派生深/浅 UI 底色
  - `deriveGradientColor(accent, isLight)`：按主题色派生一个统一的渐变对应色
- `accentColorAuto=true` 时，前端从当前主题背景图取色；当前图没有明显彩色时尝试另一主题背景图，仍无则回退到当前模式手动主题色或默认主题色。
- 主题切换后必须重新计算。管理端/用户端主题切换会调用对应的 `reapply...Background()`，其中包含主题色和 UI 底色的自动取色逻辑；新增依赖主题的异步逻辑也放在这里，并使用 `generation` 计数丢弃过期结果。
- `gradients.auto=true` 时，在主题色解析完成后立即按当前模式的生效主题色计算一个统一对应色并写入 `--admin-gradient-color` / `--user-gradient-color`；深浅模式各自计算。自动派生使用 OKLCH，色相偏移 `-40°`，深色落在安全的深色基调（`L≈0.30`）、浅色落在柔和浅色（`L≈0.90`）；灰度主题色返回 `null` 并回退手动色或各目标旧版默认色。

### 2.4 状态类颜色

以下语义色**不是**主题色，保持原样：

- 运行中 / 在线 / 已开启 / 成功：`emerald` 状态徽标
- 警告：`amber`
- 危险/错误：`rose`
- 信息/网络：`sky`

例如：

```tsx
<span className={`rounded-full px-2 py-0.5 text-[10px] ${
  enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-neutral-800 text-slate-400'
}`}>
  {enabled ? '已开启' : '已关闭'}
</span>
```

---

## 3. 开关与表单控件

### 3.1 自定义开关

```tsx
<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label="说明文字"
  disabled={pending}
  onClick={() => setChecked(!checked)}
  className={`relative h-7 w-12 shrink-0 rounded-full transition ${
    checked ? 'bg-indigo-500' : 'bg-neutral-700'
  } disabled:opacity-50`}
>
  <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
    checked ? 'left-6' : 'left-1'
  }`} />
</button>
```

规则：

- **开启态**：`bg-indigo-500`（主题色）
- **关闭态**：`bg-neutral-700`
- **滑块**：`bg-white`，位置随尺寸用 `left-1` / `left-6` 或 `left-0.5` / `left-[22px]`
- 必须提供 `aria-label` 或可访问名称、`aria-checked`
- 所在区域禁用时按钮加 `disabled:opacity-50`
- 复用尺寸：小开关 `h-6 w-11`，大开关 `h-7 w-12`
- 不要给开关写 `opacity` 到文字/滑块；禁用态只影响控件本身

### 3.2 折叠区标题中的总开关

`CollapsibleSection` 会把第一个子元素作为标题头，折叠时隐藏头部的 `[role=switch]`。总开关（如“启用个性化”“用户网页自助注册”）应放在标题行右侧，并在标题旁显示状态徽标：

```tsx
<CollapsibleSection defaultOpen={false}>
  <div className="flex flex-wrap items-start justify-between gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <Icon className="h-4 w-4 text-indigo-400" />
      <h2 className="text-sm font-semibold text-slate-100">标题</h2>
      <span className="...">已开启</span>
    </div>
    <button type="button" role="switch" ...>...</button>
  </div>
  <p className="mt-1 text-xs text-slate-500">说明文字……</p>
</CollapsibleSection>
```

### 3.3 原生控件

复选框、单选框、滑块统一：

```tsx
className="h-4 w-4 accent-indigo-500"
```

---

## 4. 一级与二级窗口不透明度

### 4.1 配置语义

- `opacity`：一级窗口（主界面）表面不透明度
- `opacitySecondary`：二级及以上窗口（弹窗、确认框、提示、预览、播放器、浮动面板、插件窗口等）表面不透明度
- 两者互不叠加。二级窗口不会继承一级窗口的不透明度。
- 文字、按钮、输入框等控件内容应保持完全不透明；只有窗口/面板的**表面背景**混入透明度。

### 4.2 管理端

管理端**不使用** `#root` 整体 `opacity`，而是由 `admin/src/lib/personalization.ts` 管理类和数据：

```text
html.admin-surface-opacity        启用表面透明度规则
html.admin-has-background         当前有自定义背景图
root.dataset.adminUiColor=custom  自动/手动 UI 底色生效
root.dataset.adminAccent=custom   自动/手动主题色生效
--admin-ui-opacity                一级表面不透明度
--admin-secondary-opacity         二级表面不透明度
--admin-surface-950 / -900        当前表面基色
```

`admin/src/styles.css` 中的规则：

- 一级窗口表面：`#root` 内匹配以下类的元素会按 `--admin-ui-opacity` 混色：
  - `bg-neutral-950`、`bg-neutral-950/30`、`/40`、`/50`、`/60`、`/70`
  - `bg-neutral-900`、`bg-neutral-900/30`、`/60`、`/80`
  - 带 `admin-backdrop` 类的遮罩除外
- 二级窗口：`#root` 内 `.admin-secondary-surface` 的自身表面，以及其内部的上述 `bg-neutral-*` 表面，按 `--admin-secondary-opacity` 混色。
- 外壳透明：有背景图时 `html.admin-has-background #root > div:first-child` 与 `#root` 保持透明，不允许新外壳底色盖住背景图。

#### 新增管理端窗口的写法

优先复用 `admin/src/components/Dialog.tsx`：

- `Modal`：自带 `admin-backdrop`（遮罩）+ `admin-secondary-surface`（窗口）
- `ConfirmDialog`：基于 `Modal`
- Toast 容器也带 `admin-secondary-surface`
- 流量详情等自定义浮窗加 `admin-secondary-surface`
- `DashboardPage.tsx`、`NetworkPage.tsx` 等文件已有示例

自定义二级窗口必须满足：

```tsx
<div className="admin-backdrop fixed inset-0 z-50 flex items-center justify-center bg-neutral-950/70 p-4 backdrop-blur-sm">
  <div className="admin-secondary-surface rounded-2xl border border-slate-800 bg-neutral-900 shadow-2xl">
    ...
  </div>
</div>
```

注意：

- **放在 `#root` 内渲染**（正常 React 组件树），不要 `createPortal(..., document.body)`；CSS 选择器依赖 `#root` 后代关系。
- 遮罩使用 `admin-backdrop`，否则会被一级表面规则误认为主面板而变成不透明/半透明表面色。
- 不要在窗口外层额外加 `opacity`；表面透明度已经由 CSS 混色实现。
- 新表面沿用 `bg-neutral-950` / `bg-neutral-900` 系列类；其他任意背景色不会自动跟随不透明度和 UI 底色。
- 新主界面外壳不要加不透明全屏底色；使用既有 Shell/容器结构。

### 4.3 用户 Web

用户 Web 的一级窗口不透明度实现是：

```css
#root {
  position: relative;
  z-index: 1;
  opacity: var(--user-ui-opacity);
}
```

有自定义背景图和 UI 底色时，`html.user-has-background[data-user-ui-color] #root > div:first-child` 必须显式保持 `background-color: transparent !important; background-image: none !important;`。否则 UI 底色规则的选择器优先级高于 `html.user-has-background #root > div:first-child`，会把页面根容器填成 UI 底色，即使蒙版透明度为 0 背景图仍被遮住。管理端对应的外壳透明规则已经覆盖这种情况，用户 Web 需要保持同等处理。

独立访客只读页（`GuestPage`）与用户 Web 共用同一套外观链路：使用 `useUserPersonalization()` 加载和轮询公开个性化配置，主页面根容器使用 `.user-home-gradient`，密码/锁定与错误页使用 `.user-login-gradient`，并沿用既有 `bg-slate-50` / `dark:bg-neutral-900` 表面类；因此主题色、渐变对应色、UI 底色、字体、背景图、蒙版和一级窗口不透明度与对应的用户 Web 登录页/主页保持一致。访客页必须在“个性化首次加载完成”且“访客初始状态已确定（ready / locked / blocked）”后调用 `finishUserAppearanceBoot()`；不要只依赖 `appearance-init.js` 的 30 秒安全定时器，否则页面虽已加载完成，启动遮罩仍会停留很久。

二级窗口必须渲染到 `#root` 外，避免继承这个 `opacity`：

- `DialogShell`：`createPortal(..., document.body)`
- `PreviewModal`：`createPortal(..., document.body)`
- 插件窗口、公告、AI 助手、音频播放器/播放列表、任务队列面板、上传面板外层都带 `user-secondary-surface`

```tsx
createPortal(
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px] dark:bg-neutral-950/70">
    <div className="user-secondary-surface w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl dark:bg-neutral-900">
      ...
    </div>
  </div>,
  document.body,
)
```

关键点：

- 外层窗口加 `user-secondary-surface`
- 必须 portal 到 `document.body`（`#root` 外）
- `.user-secondary-surface` 只把背景色混入 `--user-secondary-opacity`：

  ```css
  .user-secondary-surface {
    background-color: color-mix(
      in srgb,
      var(--user-secondary-surface-color) calc(var(--user-secondary-opacity) * 100%),
      transparent
    ) !important;
  }
  ```

- 不要在文字、按钮、输入框上再设置透明度
- 窗口内部内容需要始终保持不透明时（文本、图片、PDF、Office、视频、插件预览等），优先使用 `.user-preview-surface`（主内容面板，`--user-base-900`）、`.user-preview-media-surface`（图片等媒体底，`--user-base-800`）、`.user-preview-surface-inset`（缩进/表头/媒体外框，`--user-base-100`），参考 `web/src/components/PreviewModal.tsx`
- 账户设置等二级窗口内的表单控件：输入框和只读字段使用 `.user-dialog-field`（`--user-base-950` 按二级窗口不透明度混色），示例代码块使用 `.user-dialog-code`（深色 `--user-base-900` / 浅色 `--user-base-100`，同样按二级窗口不透明度混色）；语义警示框不要套用这些类
- 注意：用户 Web 的 UI 底色规则作用于 `#root` 内的一级界面。通过 portal 到 `document.body` 的二级窗口，外层 `.user-secondary-surface` 会通过 `--user-secondary-surface-color` 跟随 UI 底色；内部 `bg-white` / `dark:bg-neutral-900` 不会命中 `#root` 下的 UI 底色选择器。文件预览内部统一使用上述 `.user-preview-*` 类，显式跟随 `--user-base-*` 并保持不透明

---

## 5. UI 底色（Surface Color）

### 5.1 存储与生效

- 深/浅分开：`uiColorDark`、`uiColorLight`，留空为默认
- 自动：`uiColorAuto=true` 时由 Vibrant 主色派生：
  - 全部在 OKLCH 下生成；OKLCH 的 L/C 更接近感知均匀，不再用 HSL 的亮度/饱和度近似
  - 深色模式：`L≈0.245`、`C` 限制在 `0.008–0.020`；浅色模式：`L≈0.972`、`C` 限制在 `0.002–0.006`（均为 sRGB 量化后的允许范围）
  - 目标色相取 `deriveAccentColor()` 清理后的主题色相，不再对原始 swatch 做 ±24° 偏移：低彩度下偏移色相容易把紫色推成褐色、把绿色推成橄榄色。只保留极低彩度并拉开明度，避免自动 UI 底色看起来像主题色的重复；极低彩度经 sRGB 8 位量化后，实测色相可能相对目标有数度偏差。灰度图生成中性表面；无背景图回退到另一主题背景 / 手动底色 / 默认底色
- 管理端在前端设置：
  - `root.dataset.adminUiColor = 'custom'`
  - `--admin-surface-950` = 选择的底色
  - `--admin-surface-900` = `color-mix(base 92%, white)`
  - UI 底色同时覆盖 `body` 与空白画布；有背景图时 `#root` 仍保持透明
- 用户 Web 在前端设置：
  - `root.dataset.userUiColor = 'custom'`
  - `--user-base-950/900/800/100`
  - `--user-secondary-surface-color`（二级窗口表面色）
- 两端顺序一致：启用自动取色时先用当前模式的手动回退色（或默认色），背景图取色完成后替换为自动派生色；先显示手动底色/默认底色，再显示自动底色
- **默认底板**：未设置 UI 底色时，个性化开启与关闭使用同一块默认底板——深色 `#020617`（v1.0.9 `slate-950`）、浅色 `#f8fafc`；默认面板色为深色 `#0f172a`（`slate-900`）、浅色 `#ffffff`。当前组件仍使用 `neutral-*` 类，但 `admin/src/styles.css` 与 `web/src/styles.css` 的 `@theme` 已把 `--color-neutral-500…950` 映射为 v1.0.9 对应的 slate 色值，新组件继续使用既有 `neutral-*` 表面类即可，不要改回硬编码 hex。管理端 `body`、`#root`、外壳与用户 Web 的默认底板保持一致；启动加载界面的首帧默认底色单独按 5.4 使用深色 `#0a0a0a` / 浅色 `#f8fafc`。设置手动/自动 UI 底色后，个性化状态下的底板变为该 UI 底色；关闭个性化会恢复默认底板并保留已保存的 UI 底色配置

### 5.2 哪些类会跟随

**管理端**（`admin/src/styles.css`）在 `html.admin-surface-opacity` 下处理：

- 一级：`bg-neutral-950`（含 `/30` `/40` `/50` `/60` `/70`）、`bg-neutral-900`（含 `/30` `/60` `/80`）
- 二级 `.admin-secondary-surface` 内的同类表面使用二级不透明度
- `html[data-admin-ui-color] body` 与无背景时的 `#root` 使用 `--admin-surface-950`，因此背景图尚未加载完成时空白区域也先显示 UI 底色

**用户 Web**（`web/src/styles.css`）在 `html[data-user-ui-color]` 下处理：

- 浅色：`bg-slate-50`、`bg-slate-50/60` → `--user-base-950`；`bg-white`、`bg-white/85`、`/90`、`/95` → `--user-base-900`；`bg-slate-100` → `--user-base-100`
- 深色：`dark:bg-neutral-950`、`/80`、`/85` → `--user-base-950`；`dark:bg-neutral-900`、`/90`、`/95` → `--user-base-900`；`dark:bg-neutral-800` → `--user-base-800`

用户 Web 的这些表面选择器限定在 `#root` 内；二级窗口外层通过 `--user-secondary-surface-color` 跟随底色。文件预览内层不依赖 `#root` 选择器，而是通过 `.user-preview-surface` / `.user-preview-media-surface` / `.user-preview-surface-inset` 显式引用 `--user-base-*`，既跟随 UI 底色，又保持内容完全不透明。`body` 本身由 UI 底色覆盖，空白区域和图片加载前同样立即显示该底色。

门户到 `document.body` 的账户设置对话框不受上述 `#root` 规则影响。其输入框/只读字段明确使用 `.user-dialog-field`，示例代码块使用 `.user-dialog-code`：字段为 `--user-base-950`、代码块为深色 `--user-base-900` / 浅色 `--user-base-100`，均按 `--user-secondary-opacity` 混色；窗口仍使用 `--user-secondary-surface-color`（`--user-base-900` 派生），因此保留窗口与字段的层级差。

结论：新增卡片、面板、浮层请优先复用上述表面类。若确实需要新类，必须同时更新：

- 默认浅/深色值
- UI 底色覆盖规则
- 一级/二级不透明度混色规则
- 浅色模式管理端覆盖规则（如适用）

### 5.3 渐变对应色与用户 Web 主页渐变

- 所有渐变共用一个设置：`gradients.auto` 与 `gradients.colorDark` / `gradients.colorLight`。设置 `colorDark` / `colorLight` 后，同一个值会统一覆盖头像、容量条（仅不限量渐变条）、用户 Web 登录页、管理端初始化页和用户 Web 登录后主页的对应色；留空时各目标仍回退各自的 v1.0.9 默认色，而不是强制统一成同一个默认色。
- 管理端 CSS 类共用一个变量 `--admin-gradient-color`：
  - 头像：`.admin-avatar-gradient`（回退 `#0ea5e9`）
  - 初始化页：`.admin-setup-bg`（深色回退 `#020617`，浅色回退 `#eef2f7`）
- 用户 Web CSS 类共用一个变量 `--user-gradient-color`：
  - 头像：`.user-avatar-gradient`（回退 `#0ea5e9`）
  - 容量条：`.user-quota-gradient`（深色回退 `#38bdf8`，浅色回退 `#bae6fd`）
  - 用户 Web 登录页：`.user-login-gradient`（深色回退 `#020617`，浅色回退 `#e0f2fe`）
  - 登录后主页：`.user-home-gradient`（规则与默认值同用户 Web 登录页）
- 手动/自动值由两端 `admin/src/lib/personalization.ts` / `web/src/lib/personalization.ts` 在应用主题色的同一路径写变量；空字符串会移除变量，各 CSS 类自己的旧版回退值随即显示。不要把这些 fallback 改成同一个固定值，否则会丢失旧版默认视觉。
- 用户 Web 登录后主页根节点使用 `.user-home-gradient`；未设置自定义背景图时显示与登录页相同的渐变（浅色 `indigo-50 → white → #e0f2fe`，深色 `#020617 → #020617 → indigo-950`）。有自定义背景图时仍按既有规则由背景图优先，`#root > div:first-child` 不再显示渐变。管理端初始化页在启用管理端背景图时也会隐藏 `.admin-setup-bg`。
- 用户 Web 容量条仅在无限额度时使用 `.user-quota-gradient`；有限额时为纯色进度条：<70% 使用跟随主题色的 `bg-indigo-500`，≥70% 使用 `bg-amber-500`，≥90% 使用 `bg-rose-500`。不要再把有限额进度条改成渐变。
- 管理端“主题色”面板的自动取色行最右侧新增“其他设置”按钮，打开 `GradientSettingsDialog` 二级窗口；窗口内只有一组深/浅渐变对应色和自动派生开关，手动值统一覆盖所有目标。保存走现有 `POST /api/admin/settings/personalization`，恢复默认会清空这些字段。主题色自动取色开关保持在原位置，不因该入口移动；UI 底色的自动取色开关文案使用“OKLCH 感知均匀自动取色”。

### 5.4 启动加载界面

- 唯一的启动加载界面是 `index.html` 中的静态 `#appearance-loader`（云图标、“正在加载 CloudBox…”和转圈），由 `public/appearance-init.js` 添加/移除 `appearance-boot`，样式在 `public/appearance-init.css`。不要再恢复 React 内的“正在连接 CloudBox…”或“正在初始化管理控制台…”旧加载兜底页。
- 首帧默认底色：深色 `#0a0a0a`、浅色 `#f8fafc`；明暗模式由本地主题偏好（用户 Web 的 `cloudbox-theme` / 管理端的 `cloudbox.admin.theme`，或系统主题）决定。首帧不读取 UI 底色、自动取色结果或背景图。
- 加载界面自身保持透明；`appearance-boot` 期间通过 `:where(html.appearance-boot...) body` 固定默认底层。必须保留 `:where()` 的低优先级，让取得配置后的 `data-user-ui-color` / `data-admin-ui-color` 规则（`!important`）仍能覆盖默认值；背景图加载完成后也可在透明加载层后显示。
- 30 秒安全定时器只有在 `#root` 已渲染实际界面元素时才隐藏加载层并移除 `appearance-boot`；`#root` 为空时继续显示统一加载界面，避免慢加载时露出空白或旧版加载页。

---

## 6. 背景图、蒙版与字体

### 6.1 DOM 层次

管理端 `admin/index.html`：

```html
<div id="appearance-loader">...</div>
<div id="admin-personalization-bg-layer" aria-hidden="true">
  <img id="admin-personalization-bg" alt="" hidden />
  <img id="admin-personalization-bg-next" alt="" hidden />
  <div id="admin-personalization-mask" hidden></div>
</div>
<div id="root"></div>
```

用户 Web `web/index.html` 结构相同，把 `admin-` 换成 `user-`。

层次约定：

- 背景层 `#...-personalization-bg-layer` 为 `position: fixed; inset: 0; min-width: var(--app-min-width); z-index: 0; overflow: hidden`；用户 Web 另设 `min-height: var(--app-min-height)`。`body` 不再作为定位祖先
- 背景图与蒙版在层内均为 `position: absolute; inset: 0`
- `#root { position: relative; z-index: 1 }`
- 常规内容滚动时背景层固定于视口不动；当浏览器窗口小于最小页面尺寸（管理端宽度 960px、用户 Web 360×480）时，背景层尺寸取 `max(浏览器视口, 最小页面窗口)`，由两端各自的 `lib/backgroundLayerViewport.ts` 按“仅显示最小页面窗口所需”的滚动偏移平移背景层，使背景图和蒙版随页面平移。不要按整页内容高度/宽度拉伸背景，也不要让超出最小窗口后的内容滚动继续移动背景
- 外层 `overflow: hidden` 裁剪模糊产生的 `scale()` 放大，避免额外滚动区域
- 背景图通过独立的 `Image` 预加载并等待 `decode()` 完成后，才设置到当前隐藏的双缓冲槽位并取消 `hidden`；大图不会边下载边逐片显示。切换主题时旧图保持可见，新图完整加载并解码后在同一同步步骤中显示新槽位、隐藏旧槽位，避免先隐藏旧图再加载新图造成空帧闪出 UI 底色
- 背景素材 URL 使用版本号 `?v=updatedAt`，服务端返回 `Cache-Control: public, max-age=31536000, immutable`；不要移除版本号或改成 `no-store`，否则主题切换和刷新会重复下载大图。浏览器首次加载后，同一版本素材应从内存/磁盘缓存命中
- 不要把新的全屏不透明背景放在 `#root` 外层；有背景图时外壳保持透明
- 不要在窗口内部创建新的固定定位背景层盖住 `*-personalization-bg`
- 新窗口使用 `z-50` 等常规悬浮层级

### 6.2 蒙版

- 蒙版颜色跟随 UI 底色：管理端直接使用 `--admin-surface-950`，用户 Web 直接使用 `--user-base-950`，不再维护单独的 `--admin-mask-color` / `--user-mask-color`；手动或自动 UI 底色变化时蒙版颜色同步变化
- 蒙版颜色不透明度：`--admin-mask-opacity` / `--user-mask-opacity`（由 `maskOpacity` 设置）
- 背景模糊：`--admin-mask-blur` / `--user-mask-blur`（由 `maskBlur` 设置）
- 模糊作用在背景图元素本身（`filter: blur(...)` + `transform: scale(1 + blur/100)`），不依赖 `backdrop-filter`，避免 Vite/Tailwind 构建或浏览器兼容问题
- `scale()` 产生的溢出由背景层的 `overflow: hidden` 裁剪，不会产生额外滚动条
- 背景图显示前必须经过完整加载和 `decode()`；不要直接设置可见元素的 `src` 后立刻取消 `hidden`。两个背景槽位必须成对维护：显示新槽位与隐藏旧槽位要在同一同步回调中完成，并保留 `backgroundToken` 丢弃过期异步结果
- 蒙版位于背景图与 `#root` 之间，只影响背景，不影响文字、按钮、预览内容
- 背景图、蒙版、字体均只由 `personalization.ts` 的 reapply/reset 逻辑管理，新组件不要直接操作这些 DOM

### 6.3 字体

- 管理端和用户 Web 都通过 `--font-sans` 应用自定义字体
- 加载方式为 `new FontFace(...)` 后 `document.fonts.add(...)`
- 新页面沿用 `font-sans`，不要在局部写死字体覆盖 `--font-sans`
- 需要预览字体时使用同一字体变量

---

## 7. 新增窗口/页面的联调清单

### 7.1 管理端（admin）

- [ ] 主界面表面使用现有 `bg-neutral-950/900` 系列类
- [ ] 二级窗口（弹窗/浮层/提示）外层加 `admin-secondary-surface`
- [ ] 遮罩加 `admin-backdrop`
- [ ] 窗口在 `#root` 内渲染，未 portal 到 body
- [ ] 不直接给窗口或内容加 `opacity`
- [ ] 强调色/按钮/开关使用 `indigo-*`，没有 `bg-emerald-500` 等旧开关色
- [ ] 原生控件使用 `accent-indigo-500`
- [ ] 支持 `theme-light` 浅色模式与深色模式
- [ ] 有背景图时外壳透明，未遮挡 `#admin-personalization-bg`
- [ ] 检查一级/二级不透明度滑杆：文字不透明、仅面板表面透明
- [ ] 检查 UI 底色、主题色、自动取色后的颜色
- [ ] 检查蒙版开关、蒙版不透明度、背景模糊

### 7.2 用户 Web（web）与访客页

- [ ] 一级窗口仍由 `#root { opacity: var(--user-ui-opacity) }` 控制
- [ ] 二级窗口通过 `createPortal(..., document.body)` 渲染到 `#root` 外
- [ ] 二级窗口外层加 `user-secondary-surface`
- [ ] 不透明内容（文本/图片/PDF/Office/视频/插件预览等）使用 `.user-preview-surface` / `.user-preview-media-surface` / `.user-preview-surface-inset`
- [ ] 账户设置等二级窗口的输入框使用 `.user-dialog-field`，示例代码块使用 `.user-dialog-code`，并随 UI 底色与二级窗口不透明度更新
- [ ] 字幕、按钮、输入框不继承不透明度
- [ ] 强调色使用 `indigo-*` 类
- [ ] 主界面卡片/面板使用既有 `bg-white` / `bg-slate-50` / `dark:bg-neutral-900` 等表面类，以便继承 UI 底色
- [ ] 二级窗口外层使用 `user-secondary-surface`，文件预览等内容载体使用 `user-preview-surface` 系列并跟随 UI 底色
- [ ] 检查一级/二级不透明度、主题色（深/浅可不同）、自动取色、UI 底色、蒙版
- [ ] 访客页主页面使用 `.user-home-gradient`、密码/锁定页使用 `.user-login-gradient`，并调用 `finishUserAppearanceBoot()`；确认启动遮罩在访客初始状态和外观加载完成后立即消失，而不是等待 30 秒兜底

### 7.3 浏览器实测建议

1. 先保存 A 套配置：深色主题色 `#ff8800`、浅色主题色 `#3366cc`、一级不透明度 70%、二级不透明度 90%
2. 切换深/浅主题，确认强调色跟随对应主题色
3. 打开新增的二级窗口，确认只有表面变透明、文字仍清晰
4. 打开背景图与蒙版，确认背景层没有被新窗体遮住
5. 分别测试设置 UI 底色深/浅值，确认面板表面同步变化
6. 打开自动取色，确认取色变化时颜色过渡正常、无残留旧颜色
7. 点击“恢复默认”，确认所有外观配置和素材清除、没有遗留样式

---

## 8. 新增外观字段时的完整改动清单

新增配置项（例如新的外观开关或颜色）时，按顺序检查：

1. `src/shared/ipcTypes.ts`
   - `AdminPersonalization`
   - `PublicPersonalization`
   - `AdminPersonalizationUpdate`
   - 必要时 `CloudboxApi`
2. `src/core/services/settingsService.ts`
   - 字段声明表
   - 默认值与 schema
3. `src/core/services/admin/adminPersonalizationService.ts`
   - `get()`
   - `getPublic()`（关闭总开关时的默认值也必须补）
   - `update()`（校验、保存、审计 detail）
   - `reset()`（默认值）
   - `applyPreset()`（示例配置解析）
4. `src/admin-server/routes/settings.routes.ts`（保存接口 schema）
5. `src/main/ipc.ts`（桌面 IPC schema）+ `src/preload/index.ts`（如新增方法）
6. `admin/src/api/http.ts` 与 `admin/src/api/types.ts`（如有新 API）
7. `admin/src/lib/personalization.ts`
8. `web/src/api/client.ts`（`PublicPersonalization`）
9. `web/src/lib/personalization.ts`
10. `admin/src/components/PersonalizationPanel.tsx`（表单、保存、恢复、状态）
11. `resources/personalization-preset/settings.json`
12. `docs/PLUGIN_API.md` 的 `ctx.appearance.get/update/importAsset/removeAsset/applyPreset/reset`、`appearance.write` Scope 与 iframe `cloudbox:init` / `cloudbox:appearance` 字段说明；同步 `src/core/container.ts` 的宿主方法和 `src/plugin-runtime/child.cjs` 的透传
13. `docs/RELEASE_NOTES-v1.1.0.md`（当前发布说明）
14. 测试：
    - `tests/integration/adminPersonalization.test.ts`（API/服务/默认值/重置）
    - 如涉及算法：`tests/unit/appearancePalette.test.ts`

基本原则：

- 关闭总开关时，`getPublic()` 必须返回默认值，不能泄露旧配置
- `reset()` 必须把新字段恢复默认，并清除对应素材文件（如有）
- 旧客户端未发送新字段时，保持已保存值（更新逻辑用 `!== undefined` 判断）
- 新增字段必须同步到插件 API 文档、写入校验/Scope 说明，否则插件 iframe 无法适配

---

## 9. 当前相关文件索引

| 文件 | 作用 |
| --- | --- |
| `../src/shared/ipcTypes.ts` | 外观类型与 IPC/API 契约 |
| `../src/shared/appearancePalette.ts` | Vibrant 取色与派生算法 |
| `../src/core/services/settingsService.ts` | 设置默认值与 schema |
| `../src/core/services/admin/adminPersonalizationService.ts` | 个性化读写、预设、重置、素材 |
| `../src/admin-server/routes/settings.routes.ts` | 管理端 HTTP 接口 |
| `../src/main/ipc.ts`、`../src/preload/index.ts` | 桌面 IPC |
| `../admin/src/lib/personalization.ts` | 管理端外观应用、主题色/底色/蒙版/自动取色 |
| `../admin/src/styles.css` | 管理端主题、透明度、表面色、浅色覆盖 |
| `../admin/src/components/PersonalizationPanel.tsx` | 管理端个性化面板 |
| `../admin/src/components/GradientSettingsDialog.tsx` | “其他设置”渐变对应色子窗 |
| `../admin/src/components/Dialog.tsx` | 管理端二级窗口组件 |
| `../web/src/lib/personalization.ts` | 用户 Web 外观应用 |
| `../web/src/lib/useUserPersonalization.ts` | 用户 Web 与访客页共享的外观加载/轮询 |
| `../web/src/styles.css` | 用户 Web 表面色、二级窗口、透明度 |
| `../web/src/components/GuestPage.tsx` | 访客只读页（复用用户 Web 外观与启动完成逻辑） |
| `../web/src/components/Dialog.tsx` | 用户 Web 二级窗口 |
| `../web/src/components/PreviewModal.tsx` | 用户 Web 预览二级窗口参考实现 |
| `../docs/PLUGIN_API.md` | 插件可读外观字段与 iframe 消息 |

---

## 10. 当前版本补充说明

- 管理端主题色面板已拆分为“深色模式主题色 / 浅色模式主题色”两个小框，与 UI 底色一致；主题色区域不再提供单独的“恢复默认”按钮。
- 管理端“个性化设置”总开关位于标题栏右侧（与“用户网页自助注册”一致），独立的总开关卡片已移除。
- 底部“恢复默认”按钮位于“示例个性化”左侧，带确认弹窗，会清除自定义颜色、渐变对应色、不透明度、蒙版、背景与字体。
- 主题色面板新增“其他设置”入口；其子窗只有一组深/浅“渐变对应色”和自动派生开关，手动设置时统一覆盖头像、容量条、用户 Web 登录页、管理端初始化页、用户 Web 登录后主页的全部渐变；留空时各目标回退自己的 v1.0.9 默认色。主题色自动取色开关位置不变，UI 底色自动取色开关文案为“OKLCH 感知均匀自动取色”。恢复默认也会清除这些渐变配置。
- UI 底色自动取色改为 OKLCH：深/浅模式使用固定感知明度区间和极低彩度，色相使用清理后的主题色相且不再偏移，避免低彩度底色出现偏褐/偏橄榄的脏色；默认关闭或刚开启个性化时仍使用 v1.0.9 默认色。
- 用户 Web 登录后主页新增渐变背景（与登录页同规则）；有自定义背景图时由背景图优先。容量条仅不限量时使用渐变；有限额容量条恢复纯色，70%/90% 高占用阈值使用琥珀/玫红警示纯色。
- 所有开关开启态统一使用 `bg-indigo-500`（主题色）；绿色保留给运行状态/成功状态徽标。
- 管理端与用户 Web 的 `accentColorDark` / `accentColorLight` 均生效；`accentColor` 仅为兼容别名。
