# 系统截图工具（Ctrl/Cmd+Shift+X）— 设计文档

日期：2026-12-19
状态：已确认（用户确认方案）
关联：

- `apps/web/src/App.tsx`（根挂载点，与 `ToastContainer` / `PointsToast` 同级）
- `apps/web/src/kiosk/desktopBridge.ts`（桌面壳桥类型）
- `apps/desktop/main.js`、`apps/desktop/preload.js`、`apps/desktop/lib/`、`apps/desktop/scripts/verify-asar.js`
- `docs/constraints/pc-app-学习管控.md`（桌面壳约束）

## 1. 目标

在系统内提供一套开箱即用的截图工具：用户按 `Ctrl+Shift+X`（macOS 为 `Cmd+Shift+X`）即可冻结屏幕、框选区域、标注，完成后**把选区 PNG 复制到系统剪贴板**。不依赖用户会使用操作系统自带截图，也不要求页面事先有图片输入框。

- Web 端与 Electron 桌面壳共用同一套截图编辑交互。
- 支持完整标注：矩形、椭圆、箭头、画笔、文字、马赛克、颜色、线宽、撤销/重做、选区移动与 8 向调整。
- 输出按**截图原始像素分辨率**裁剪导出 PNG，不因编辑界面缩放而降低清晰度。
- 截图结果只进系统剪贴板，用户随后可自行 `Ctrl/Cmd+V` 粘贴到本系统作答区、白板或任何其他应用。

非目标：

- 不自动插入当前输入框/白板，不做「贴图浮窗」（类似 Snipaste 的贴图），不做另存文件/下载。
- 不做滚动长截图、OCR、录屏、GIF 录制。
- 不做应用外（窗口未聚焦时）的系统级全局热键。
- 不做图片二次编辑/历史记录管理。

## 2. 平台限制（产品已确认口径）

| 环境 | 行为 |
|---|---|
| Electron 桌面壳（macOS / Windows） | 主进程直接截取当前窗口所在显示器的整屏，不弹共享选择；macOS 首次需在「系统设置 → 隐私与安全性 → 屏幕录制」授权，失败时提示具体原因；复制走桌面壳原生剪贴板 |
| Web，`localhost` 或 `HTTPS` | 通过浏览器 `getDisplayMedia` 获取屏幕画面，每次截图由浏览器弹出共享确认（浏览器安全限制，无法去掉）；复制走浏览器剪贴板接口 |
| Web，`http://` 局域网地址（如 `http://192.168.1.5:5173`） | 浏览器禁止截屏与写图片剪贴板。按快捷键时直接提示「当前浏览器环境需通过 HTTPS 或 localhost 访问才能截屏，请使用 PC App」，不进入截图层 |

不做页面 DOM 重绘降级，不做自动下载兜底。

## 3. 方案选型

| 方案 | 结论 | 理由 |
|---|---|---|
| **页面内悬浮层 + 按环境切换取图来源** | 选定 | Web 与 Electron 共用一套 React 编辑界面；不新增窗口，不触碰 kiosk 窗口锁定与守护逻辑；学生端本来就是全屏 kiosk，悬浮层视觉上即整屏覆盖 |
| Electron 另开透明全屏窗口 | 否决 | 需要处理新窗口生命周期、焦点与 `kiosk-guard` 的配合，复杂度和回归风险高；方案 A 在学生端效果已一致 |
| Web 用页面 DOM 重绘截图 | 否决 | 截不到其他窗口，KaTeX / 图片 / 复杂布局还原不可靠，不满足「整个屏幕」 |

## 4. 总体结构与数据流

```
窗口 keydown (捕获阶段)
  └─ ScreenshotHost 匹配 Ctrl/Cmd+Shift+X，阻止默认行为与重复触发
       └─ 取图适配层 captureScreen()
            ├─ Electron：preload 桥 k12Desktop.captureScreen()
            │     → ipcRenderer.invoke('screenshot:capture')
            │     → 主进程 lib/screenshot.js：desktopCapturer 截当前显示器
            └─ Web：navigator.mediaDevices.getDisplayMedia()
                  → 抓取一帧完整画面，立即停止所有 track
       └─ 得到 { dataUrl, width, height }（原图自然像素尺寸）
            └─ <ScreenshotOverlay> 打开：冻结画面 fit 到视口，进入编辑态
                 ├─ 框选 / 调整选区 / 标注 / 撤销重做
                 └─ 完成（Enter / 双击 / 点击完成）
                      ├─ 按选区在原图分辨率上合成 → PNG Blob
                      ├─ 写剪贴板适配层 writePngToClipboard(blob)
                      │    ├─ Electron：k12Desktop.writeClipboardImage(dataUrl)
                      │    │     → ipcRenderer.invoke('screenshot:write-clipboard', dataUrl)
                      │    │     → 主进程校验 PNG data URL 后 clipboard.writeImage
                      │    └─ Web：navigator.clipboard.write([ClipboardItem({'image/png': blob})])
                      ├─ 成功：关闭悬浮层 + toast「截图已复制到剪贴板」
                      └─ 失败：保留悬浮层（不丢用户标注）+ toast 失败原因
```

`<ScreenshotHost />` 挂在 `App.tsx` 根节点（`RouterProvider` 之外、与 `ToastContainer` 同级），保证任何路由——包括训练轨全屏页、登录页、家长端——都能触发。

## 5. 触发与快捷键

### 5.1 全局触发

- 监听 `window` 的 `keydown`，`capture: true`。
- 匹配条件：
  - `(e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey`（macOS 允许 Cmd，Windows/Linux 允许 Ctrl；两者同时按也接受）
  - `e.code === 'KeyX' || e.key.toLowerCase() === 'x'`（优先物理键位，兼容不同键盘布局）
  - 忽略 `e.isComposing` 与输入法合成态（`keyCode === 229`）
  - 忽略 `e.repeat`（长按不重复进入）
- 命中后 `preventDefault()` + `stopImmediatePropagation()`，不再让页面其他快捷键看到这次按键。
- 截图生命周期处于 `capturing` / `editing` / `copying` 时，再次按快捷键直接忽略。
- 不限定登录角色与页面：学生、家长、管理员页面均可用。
- Electron 的 Windows 键盘钩子只吞指定管控组合（`Alt+Tab` / `Win` / `Alt+F4` / `Ctrl+Shift+Esc` 等），`Ctrl+Shift+X` 放行，不受影响。桌面壳不额外注册 `globalShortcut`，窗口失去焦点时不触发。

### 5.2 截图层内的键盘

截图层打开期间，键盘事件由截图层接管，页面原有快捷键不响应；文字输入框内正常输入、中文输入法组合正常。

| 按键（非文字编辑态） | 行为 |
|---|---|
| `Enter` | 完成并复制（正在输入文字或输入法组合中时不触发完成） |
| `Esc` | 取消截图并关闭；正在输入文字时先取消本次文字输入（关闭输入框、丢弃未提交文字），再按一次 Esc 才关闭截图层 |
| `Ctrl/Cmd+C` | 复制并关闭 |
| 双击选区内（无文字输入中） | 完成并复制 |
| `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` | 撤销 / 重做标注 |

文字输入框打开时，`Enter`（非输入法组合态）只提交文字、`Esc` 只取消本次文字、`Ctrl/Cmd+C/V/X/A/Z` 等编辑快捷键交给输入框自身原生处理，不触发截图完成/撤销/复制。

## 6. 取图适配层

### 6.1 统一返回类型

```ts
export interface CapturedScreen {
  dataUrl: string; // PNG data URL，原始像素分辨率
  width: number;   // 原图自然像素宽
  height: number;  // 原图自然像素高
}

export type CaptureOutcome =
  | { ok: true; screen: CapturedScreen }
  | { ok: false; code: CaptureErrorCode; message?: string };

export type CaptureErrorCode =
  | 'unsupported-insecure'   // Web 非安全上下文 / 缺少 mediaDevices
  | 'cancelled'              // Web 用户关闭共享选择器
  | 'permission-denied'      // Electron 无屏幕录制权限
  | 'bridge-unavailable'     // 桌面壳仍是旧 preload（缺少截图接口）
  | 'failed';                // 其他异常
```

适配层 `captureScreen(isDesktop)` 的分支：

1. `window.k12Desktop` 存在：桌面端。若 `typeof window.k12Desktop.captureScreen !== 'function'` → `bridge-unavailable`；否则调用 invoke，把主进程返回结构映射为 `CaptureOutcome`（主进程永不抛 reject，异常在返回对象里编码；若 IPC 本身抛错也归 `failed`）。
2. 否则 Web 端：若 `!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia` → 立即返回 `unsupported-insecure`。
3. 其余走 `getDisplayMedia` 流程。

### 6.2 Web `getDisplayMedia` 流程

- 必须在触发快捷键的 keydown 处理链**同步**调用（中间不能先 `await` 其他操作），否则可能丢失用户手势激活。
- 约束：`{ video: { displaySurface: 'monitor' }, audio: false }`。`displaySurface` 只是偏好提示，用户在浏览器选择器里选择窗口/标签页也接受，按实际返回内容处理。
- 抓帧：
  1. 创建 `<video muted playsInline>`，`srcObject = stream`，等待 `loadedmetadata` 后 `play()`。
  2. 优先用 `ImageCapture(videoTrack).grabFrame()` 得到 `ImageBitmap`（支持时）；否则 `requestVideoFrameCallback` / 等一帧后 `drawImage(video, 0, 0, video.videoWidth, video.videoHeight)` 到离屏 canvas。
  3. 统一转成 PNG data URL（`canvas.toDataURL('image/png')` 或 `OffscreenCanvas.convertToBlob` → FileReader / `URL.createObjectURL` 后读回；最终统一返回 data URL 字符串，避免生命周期管理）。
- **`finally` 中停止 stream 所有 track** 并清空 `video.srcObject`；无论成功失败或抛错都必须停，屏幕共享指示立即消失。
- 错误映射：
  - `AbortError` / `NotAllowedError`（用户关闭选择器）→ `cancelled`，宿主静默回到 idle（不弹 toast）。
  - 其他 `DOMException` 或过程异常 → `failed`。
- 尺寸：使用视频轨道的自然分辨率 `videoWidth/videoHeight`（或 ImageBitmap 尺寸）；若为 0 视为 `failed`。

### 6.3 Electron 主进程截屏

主进程通过 `lib/screenshot.js`（依赖注入，便于单测）提供：

```js
createScreenshotService({
  desktopCapturer, screen, clipboard, nativeImage,
  systemPreferences, log, platform,
}):
  captureForWindow(window) -> { ok: true, dataUrl, width, height }
                             | { ok: false, code: 'permission-denied'|'empty'|'forbidden'|'error' }
  writePngToClipboard(dataUrl) -> { ok: boolean }
```

截屏步骤：

1. **sender 校验**：仅接受当前主窗口 `webContents` 发来的请求（`event.sender === win.webContents`）；否则 `{ ok:false, code:'forbidden' }`，不返回屏幕内容。
2. 选显示器：`screen.getDisplayMatching(win.getBounds())`（当前窗口所在的那块屏幕；窗口跨屏时取重叠最大的）。减少多显示器截错：不用光标所在屏。
3. 物理分辨率缩略图尺寸：
   - `scale = display.scaleFactor || 1`
   - `thumbnailSize = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) }`
   - Retina / 高 DPI 下得到真实物理像素，不出现 1440×900 的半分辨率图。
4. `desktopCapturer.getSources({ types: ['screen'], thumbnailSize, fetchWindowIcons: false })`，按 `source.display_id === String(display.id)` 选择；找不到匹配且仅有一个源时用第一个兜底；否则返回 `empty`。
5. 权限与空图：
   - macOS 上若 `systemPreferences.getMediaAccessStatus('screen')` 为 `denied` / `restricted` → 直接 `{ ok:false, code:'permission-denied' }`（不白白调一次产生黑图）。
   - `not-determined` 或 Windows/Linux：照常调用，由系统弹首次授权；若 `source.thumbnail.isEmpty()` 或尺寸为 0，macOS 归为 `permission-denied`，其他平台归为 `empty`。
6. 返回 `source.thumbnail.toDataURL()`（PNG data URL）与 `getSize()` 的宽高。任何异常被捕获，记录 `log` 后返回 `{ ok:false, code:'error' }`，**不向渲染层抛 reject**。

多显示器/缩放边界：`display.scaleFactor` 可能是 1.25、1.5 等非整数，取整即可，渲染层按实际返回的 `width/height` 做坐标映射，不假设 2 倍。

### 6.4 Electron 写剪贴板

- IPC 入参只接受一个字符串，校验：
  - `typeof dataUrl === 'string'`
  - 以 `data:image/png;base64,` 开头
  - 长度上限 `20 * 1024 * 1024` 字符（约 20 MB 的 PNG 数据，足够 5K 屏全屏截图）
  - `nativeImage.createFromDataURL(dataUrl)` 非 `isEmpty()` 且宽高 > 0
- 通过后 `clipboard.writeImage(image)`，返回 `{ ok: true }`；任一校验失败或写入异常返回 `{ ok: false }`。
- 不写文件系统、不接受路径、不接受任意 MIME。IPC handler 同样校验 sender 属于主窗口。

## 7. 截图编辑层（`<ScreenshotOverlay>`）

### 7.1 生命周期状态机

```
idle
  ──(快捷键 + 环境可用)──► capturing
capturing
  ──(取图成功)──────────► editing
  ──(cancelled)─────────► idle（静默）
  ──(失败/不支持)───────► idle（toast 对应用户文案）
editing
  ──(Enter / 双击 / 完成按钮)──► copying
  ──(Esc / 取消按钮)──────────► idle（关闭，不复制）
copying
  ──(成功)──────────────► idle（关闭 + toast「截图已复制到剪贴板」）
  ──(失败)──────────────► editing（保留选区与全部标注 + toast 失败原因）
```

- `capturing` 期间不渲染悬浮层（Web 此时浏览器共享选择器在最上层；Electron 截屏通常 < 100ms）；但状态已置为 `capturing`，重复快捷键被忽略。
- `editing` 进入时：无选区、无标注，默认工具为「选区/调整」；鼠标在图上为十字光标。
- `copying` 期间禁止再次触发复制/编辑操作（按钮 loading 态或忽略），防止重复写剪贴板；失败回 `editing` 时保留全部状态。
- 关闭（任何路径回 idle）时释放视频流/临时 canvas、移除所有全局监听；切题/路由跳转不影响（悬浮层在根节点，覆盖全页，关闭前页面仍可见但被遮罩挡住不可操作）。

### 7.2 舞台与坐标系

- 悬浮层 `position: fixed; inset: 0; z-index: 高于页面所有内容（如 z-[999]）；background: 深色遮罩`，全屏不可滚动，阻断下层页面的鼠标/触摸事件。
- 冻结画面按 `object-fit: contain` 等比例缩放居中放入视口（必要时四周留黑边），称为「舞台图区」：
  - 原图自然像素：`W_s = captured.width`、`H_s = captured.height`。
  - 舞台图区 CSS 尺寸：`(W_css, H_css) = fitContain(W_s, H_s, viewportW, viewportH)`。
  - 换算比例：`stageScale = W_css / W_s`（H 同理，取较小值保证一致）。
  - 屏幕坐标 → 源坐标：`sourceX = (clientX - imageRect.left) / stageScale`，`sourceY = (clientY - imageRect.top) / stageScale`。
- **选区与所有标注统一存储为原图源像素坐标**（小数精度），渲染/命中测试时按 `stageScale` 映射到 CSS。这样：
  - Electron 全屏 kiosk + Retina（图 2880×1800、CSS 视口 1440×900）时 `stageScale = 0.5`，视觉 1:1 对应原屏幕；
  - Web 或 Electron 非全屏窗口时图被缩小显示，但导出仍从原图裁剪原始像素，清晰度不损失；
  - 尺寸标签显示源像素（如 `640 × 480`）。
- 舞台上的画布是 `<canvas>`：backing store 固定为原图自然像素 `W_s × H_s`，CSS 显示尺寸为舞台图区 `W_css × H_css`（由浏览器缩放显示）。绘制始终在源像素坐标系里进行，预览与导出复用同一绘制函数，天然所见即所得，马赛克块大小也不会因预览缩放而失真。
- 触摸/鼠标统一用 Pointer Events（`pointerdown/move/up/cancel`，`setPointerCapture`），鼠标左键/触摸/手写笔均可用。

### 7.3 选区

选区类型：`{ x, y, w, h }`（源像素，`x,y` 可为小数，导出前取整并 clamp）。

阈值常量（统一由 CSS 像素换算为源像素，避免不同缩放比下手感漂移）：

- 误点阈值：拖选/绘制位移 < `3 / stageScale` 源像素（即 3 CSS px）不产生选区或标注；框选起点到抬起尤其按 `4 / stageScale` 判断（4 CSS px）。
- 最小选区边长：`MIN_SEL = Math.max(4, Math.round(10 / stageScale))` 源像素（即视觉约 10 CSS px），框选不足补齐、调整大小不可低于此值，且始终 clamp 在图内。
- 控制点命中热区 `16×16 CSS px`（换算源像素用于测试），视觉 `8×8 CSS px`。

交互：

1. **重新框选**：无选区时（或当前工具为「选区/调整」且在选区外遮罩按下）在舞台上按下拖拽：起点 `(x0,y0)`、终点随指针更新，矩形归一化，clamp 到 `[0,W_s]×[0,H_s]`。
2. **取消框选**：按下到抬起位移不足 `4 CSS px`（换算源像素）视为误点，不产生选区。
3. **最小尺寸**：拖选产生的选区边长小于 `MIN_SEL` 时按最小值补齐（仍限制在图内）；调整大小时不允许缩到低于 `MIN_SEL`。
4. 选区外区域覆盖半透明深色遮罩（如 `rgba(0,0,0,0.55)`），选区内保持原图亮度。
5. 选区边框：1 CSS px 品牌色/白色描边（与深色背景形成对比），显示 8 个控制点（nw/n/ne/e/se/s/sw/w），控制点视觉 `8×8 CSS px`，命中热区约 `16×16 CSS px`。
6. **8 向调整**：拖动控制点时对边/对角固定，实时更新对应边；clamp 在图内并满足最小尺寸。
7. **移动选区**：当前工具为「选区/调整」时在选区内部按下拖动（非控制点）整体平移选区，clamp 在图内。
8. **尺寸标签**：选区上方或内部左上角显示 `宽 × 高`（源像素、四舍五入整数，如 `640 × 480`）；选区贴近顶部时改放选区下方。
9. **重新框选会清空全部标注与撤销/重做栈**；移动/调整选区**不**清空标注（标注保持源坐标，导出时按新选区裁剪；被裁掉的部分不可见，扩大选区后又可见）。
10. 已选工具为绘制工具时，在选区外按下不重开选区（避免误清标注），直接忽略。

### 7.4 标注模型与工具

```ts
interface BaseAnno { id: string; color: string; }
type Annotation =
  | BaseAnno & { type: 'rect';    x: number; y: number; w: number; h: number; stroke: number }
  | BaseAnno & { type: 'ellipse'; x: number; y: number; w: number; h: number; stroke: number }
  | BaseAnno & { type: 'arrow';   from: Point; to: Point; stroke: number }
  | BaseAnno & { type: 'brush';   points: Point[]; stroke: number }
  | BaseAnno & { type: 'text';    x: number; y: number; text: string; fontSize: number }
  | BaseAnno & { type: 'mosaic';  x: number; y: number; w: number; h: number; block: number };
```

（`Point = { x: number; y: number }`，全部为源像素坐标；`id` 用 `crypto.randomUUID()?.() ?? 随机串`；`stroke`、`fontSize`、`block` 均为源像素值，由 CSS 像素值除以 `stageScale` 换算，保证视觉一致。）

工具栏（深色中性浮条，不随页面主题变化，线性 SVG 图标、无 emoji、按钮带 `aria-label` 与 `title`）：

- 工具（单选，默认「选区/调整」）：**选区/调整**（光标）、**矩形**、**椭圆**、**箭头**、**画笔**、**文字**、**马赛克**。
- 颜色：6 个色块，默认红色 `#F5222D`；色板：`#F5222D`、`#FFD400`、`#22C55E`、`#2563EB`、`#FFFFFF`、`#111827`。选中色块有描边指示。
- 线宽：细 / 中 / 粗三档（对应源屏幕 CSS 厚度 2 / 4 / 7 px，换算为源像素 `thickness / stageScale`），默认「中」。
- 历史：撤销、重做（栈空时禁用置灰）。
- 动作：取消（Esc）、完成（Enter，主按钮品牌色 `#FF6B35` 白字）。
- 定位：默认悬浮在选区下方居中（距离选区 8 CSS px）；下方空间不足（工具栏会超出视口）时放到选区上方；左右 clamp 在视口内。无选区时不显示工具栏（只显示顶部/居中一行轻提示「拖拽选择区域，Esc 取消」）。

各工具行为：

- **矩形**：选区内按下拖到抬起；绘制描边矩形（不填充）；位移 < 3 CSS px 的点击不产生标注。
- **椭圆**：同上，按外接矩形绘制描边椭圆。
- **箭头**：从起点到终点绘制直线 + 终点处实心三角箭头（箭头大小随线宽：`max(10, 4*stroke)` CSS px 等价源像素）。终点与起点距离过短（< 3 CSS px）丢弃。
- **画笔**：自由手绘折线，记录经过的源坐标点（相邻采样点距离 ≥ 1 CSS px 才追加），圆头圆角连接（`lineCap/lineJoin = 'round'`）；抬起时点数 < 2 丢弃。
- **文字**：
  - 在选区内点击 → 该位置（源坐标）弹出浮动 `textarea`，默认字号 `18 CSS px`（换算源像素 `18 / stageScale`），文字颜色取当前颜色，透明/深色半透明底便于看清。
  - 支持中文输入法与多行（`Shift+Enter` 换行；输入法组合中的 `Enter` 不结束）；`Enter`（非组合态）或点击输入框外 / 切换工具 / 开始其他操作 → 提交；`Esc` → 取消本次文字输入（丢弃文字并关闭输入框，截图层保持打开）。
  - 点击输入框外时这一下只用于提交文字，不同时触发新的画笔/选区/另一段文字。
  - 提交时去除纯空白；空文本不生成标注；文字左上角为点击点，按 `\n` 分行绘制，行高 `1.35 * fontSize`。
  - 文字输入框打开时为普通文本输入，不触发截图快捷键（`Ctrl/Cmd+Z` 等交给输入框自身）。
  - 提交后文字作为普通标注，不支持再次编辑（本期），可撤销。
- **马赛克**：
  - 在选区内拖出矩形区域；拖动中实时预览像素化效果，抬起提交。
  - 应用方式：对**当前已合成画面**（底图 + 此前标注）取该矩形区域，以 `block`（默认 `10 CSS px / stageScale`，源像素取整 ≥ 4）为块大小做像素化（区域缩小到 `ceil(w/block) × ceil(h/block)` 再以最近邻放大回原区域），写回合成画面。
  - 块状化在提交时生效，保证顺序语义：马赛克之前画的标注会被打码，之后画的标注不被影响；撤销后恢复原画面（由重建合成保证）。
  - 位移 < 3 CSS px 丢弃；马赛克忽略颜色与线宽。
- 标注允许超出选区边界绘制（只要起点在选区内），预览时按选区裁剪显示，导出时自然被裁掉。

### 7.5 撤销/重做与合成渲染

- 历史结构：已提交标注数组 `annotations: Annotation[]` + 撤销栈/重做栈（保存操作前快照，上限 50 步即可；简单实现可直接存数组副本）。
  - 新标注提交：清空重做栈，压入撤销栈。
  - 撤销：弹出最后一条标注到重做栈；重做反之。
  - 重新框选：清空标注与两栈。
  - 移动/调整选区、切换工具、切颜色/线宽：不进历史。
  - 文字输入框未提交时按 `Esc` 取消输入，不产生历史记录。
- 合成渲染函数（纯函数，输入底图 + 标注数组 + 坐标系/画布）：
  1. 先绘底图（原图 `drawImage`）。
  2. 按数组顺序依次绘制标注。每个标注在绘制前设置 `ctx.save(); ctx.beginPath(); ctx.rect(sel.x, sel.y, sel.w, sel.h); ctx.clip();`（预览与导出均裁到选区），绘完 `ctx.restore()`。
  3. 马赛克按 §7.4 读当前画布区域像素化后再画回（`imageSmoothingEnabled = false`）。
  4. 进行中的标注（拖拽中）作为最后一条临时绘制，不写入历史，不存入合成底图缓存；抬起后才提交。
- 预览与导出必须调用同一套绘制函数、使用同一组源像素坐标与线宽，只是画布尺寸/裁剪范围不同，保证所见即所得。
- 性能：绘制过程可维护「底图 + 已提交标注」的离屏缓存画布，拖动草稿时每帧只重绘缓存 + 草稿；撤销/重做或马赛克提交后重建缓存。以 `requestAnimationFrame` 合帧重绘即可。

### 7.6 导出与复制

- 点击完成/Enter/双击时：
  1. 若文字输入框打开，先提交文字输入（口径见 §5.2 / §7.4：文字编辑中的 Enter 只结束文字编辑，不直接完成截图）。
  2. 取整/夹紧选区：`x0 = clamp(Math.round(sel.x), 0, W_s - 1)`、`y0` 同理；`w = clamp(Math.round(sel.w), 1, W_s - x0)`、`h` 同理。若选区无效（不存在或宽高 < 1）→ 不复制，无操作或 toast「请先选择截图区域」（建议完成按钮在无选区时禁用，Enter 无选区时无操作）。
  3. 创建输出 canvas（`width = w`、`height = h`），把「底图 + 全部已提交标注 + 已提交文字」按源像素合成结果裁剪绘制：
     - 等价于先在完整合成画布绘制，再 `drawImage(full, x0, y0, w, h, 0, 0, w, h)`；或直接在输出 canvas 上平移 `-x0,-y0` 后重放同一绘制函数。
  4. `toBlob('image/png')`（异步；失败归复制失败）→ `copying` 状态 → 写剪贴板适配层：
     - Electron：blob → data URL（`FileReader.readAsDataURL`）→ `k12Desktop.writeClipboardImage(dataUrl)`；返回 `{ ok: false }` 或桥缺失 → 失败。
     - Web：`navigator.clipboard?.write` 与 `ClipboardItem` 存在时 `write([new ClipboardItem({ 'image/png': blob })])`；任一缺失或抛错 → 失败。
  5. 成功：关闭悬浮层 + `toast('success', '截图已复制到剪贴板')`。
  6. 失败：回到 `editing`（保留全部状态），`toast('error', 失败文案)`。

失败文案：

| 场景 | 文案 |
|---|---|
| Web 非安全上下文 / 无 mediaDevices | 「当前浏览器环境需通过 HTTPS 或 localhost 访问才能截屏，请使用 PC App」 |
| Web getDisplayMedia 非取消类失败 / 抓帧失败 | 「截屏失败，请重试」 |
| 桌面壳旧 preload 缺少接口 | 「桌面端截图功能未就绪，请重启 PC App」 |
| 桌面壳 macOS 屏幕录制权限不足（或 macOS 空图） | 「无法截屏：请在系统设置 → 隐私与安全性 → 屏幕录制中允许本应用，然后重试」 |
| 桌面壳其他截屏失败 | 「截屏失败，请重试」 |
| Web 写剪贴板失败 | 「复制失败：浏览器未允许写入剪贴板」 |
| Electron 写剪贴板失败/桥缺失 | 「复制失败，请重试」 |
| 完成时无选区 | 不触发；完成按钮 disabled；Enter 无操作 |

## 8. 界面与可访问性约定

- 截图层是中性深色工具界面，**不跟随学生日/夜主题与家长主题**（截图遮罩需要压暗画面、工具栏需与任何页面都有对比度）；独立于 `data-theme` 作用域，挂载在根节点下。
- 无 emoji、无装饰元素；全部图标为线性 SVG（`stroke="currentColor"`）。
- 工具栏按钮均 `type="button"`，带 `aria-label`（如「矩形」「撤销」「取消截图」「完成截图」）与 `title` 提示；选中工具 `aria-pressed="true"`。
- 打开时焦点移到截图层根容器（`tabIndex={-1}`）；关闭后不主动抢回下层焦点（用户可继续点击页面）。
- 禁止选中页面文字、禁止触摸滚动穿透（`touch-action: none`）；悬浮层打开时 body 可不再滚动（不影响页面恢复）。
- 无障碍下无颜色单一信息：选中的工具/色块除颜色外有边框/对比指示；尺寸用文字标签。

## 9. 代码落点与职责

### 9.1 Web（`apps/web/src/screenshot/`）

| 文件 | 职责 |
|---|---|
| `types.ts` | `CapturedScreen`、`CaptureOutcome`、`Selection`、`Point`、`Annotation`、工具/颜色/线宽常量 |
| `geometry.ts` | 纯函数：fit/坐标换算、选区归一化/clamp/最小尺寸、8 向 resize、move、`pointerFromEvent` 换算；**不依赖 DOM** |
| `annotations.ts` | 纯函数：标注创建/校验、撤销/重做栈逻辑（可与 React 状态分离）、箭头几何点计算、文字分行 |
| `render.ts` | 合成绘制：`drawAnnotations(ctx, annotations, opts)`、`renderSelectionToBlob(...)`；马赛克像素化；可注入 canvas factory 便于测试 |
| `capture.ts` | `captureScreen()`：桌面桥 / Web `getDisplayMedia`、错误映射、轨道清理 |
| `clipboard.ts` | `writePngToClipboard(blob)`：桌面桥 / Web Clipboard API、错误映射 |
| `ScreenshotOverlay.tsx` | 编辑界面组件（舞台、选区、8 控制点、工具栏、文字输入框、键盘与 pointer 手柄） |
| `ScreenshotHost.tsx` | 根级宿主：全局快捷键监听、状态机（idle/capturing/editing/copying）、调用取图/复制适配、toast 与关闭 |
| `ScreenshotOverlay.test.tsx` / `geometry.test.ts` / `annotations.test.ts` / `render.test.ts` / `capture.test.ts` / `clipboard.test.ts` / `ScreenshotHost.test.tsx` | 测试 |

接入：

- `apps/web/src/App.tsx`：挂 `<ScreenshotHost />`（与 `ToastContainer` 同级，`AppRouter` 之外）。
- `apps/web/src/kiosk/desktopBridge.ts`：`K12DesktopBridge` 增加可选方法
  ```ts
  captureScreen?: () => Promise<
    | { ok: true; dataUrl: string; width: number; height: number }
    | { ok: false; code: 'permission-denied' | 'empty' | 'forbidden' | 'error'; message?: string }
  >;
  writeClipboardImage?: (dataUrl: string) => Promise<{ ok: boolean }>;
  ```
  截图模块直接用 `window.k12Desktop?.captureScreen` 探测（不混入 kiosk 锁定逻辑）。

### 9.2 Electron（`apps/desktop/`）

| 文件 | 改动 |
|---|---|
| `lib/screenshot.js`（新增） | `createScreenshotService(deps)`：`captureForWindow(win)`、`writePngToClipboard(dataUrl)`；纯依赖注入，不直接 `require('electron')`，便于测试 |
| `lib/screenshot.test.js`（新增） | 单测（见 §10） |
| `main.js` | 引入 service；注册 `ipcMain.handle('screenshot:capture', ...)` 与 `ipcMain.handle('screenshot:write-clipboard', ...)`（sender 校验为当前主窗口 `webContents`）；窗口销毁/重建后仍指向当前窗口（闭包读取模块级当前 window 或按 win 注册并清理） |
| `preload.js` | `contextBridge` 增加 `captureScreen`、`writeClipboardImage`；更新顶部注释说明：这是两个**窄能力**（只取当前屏幕 PNG / 只写 PNG data URL 到剪贴板），不接受路径、不暴露 `fs`/任意 `ipcRenderer.invoke`；其他约束不变 |
| `scripts/verify-asar.js` | `REQUIRED` 增加 `'lib/screenshot.js'`（漏了安装包缺件，护栏测试会红） |
| 相关护栏/桥接测试 | 若现有测试断言 preload 暴露字段或 main 接线，同步更新；新增接线护栏测试：preload 含两个方法名、main 注册两个 IPC 通道且调用 sender 校验、`REQUIRED` 含 `lib/screenshot.js` |

安全约束：IPC 请求不带路径/任意参数；`capture` 无入参；`write-clipboard` 严格校验 PNG data URL 前缀与大小并检查 sender；不扩大 preload 其它暴露面；不改 kiosk 逻辑。

## 10. 测试与验收

### 10.1 Web 单测（vitest）

- **快捷键**：Ctrl+Shift+X 与 Meta+Shift+X 触发；忽略 repeat、alt 组合、输入法组合态；触发时 `preventDefault` 且不冒泡；生命周期非 idle 时忽略；卸载后监听移除。
- **坐标换算**：不同视口/图片比例（1:1、缩小、黑边偏移）下 CSS↔源坐标往返误差；Retina 0.5 stageScale 情况。
- **选区几何**：拖选正向/反向归一化、clamp 到边界、最小尺寸补齐、小于 4px 不产生；8 向 resize 各固定对边、最小尺寸限制；move clamp；尺寸标签四舍五入。
- **标注与历史**：新增/撤销/重做/重做栈清空/上限；重新框选清空；空文字丢弃；短点击不产生形状；箭头端点/三角尺寸；画笔采样；文字分行。
- **渲染**：用 mock 2D context 或 node-canvas 不可用时 mock 断言调用顺序/裁剪路径/马赛克缩放大参数；验证导出按选区取整裁剪、尺寸等于选区源像素；预览与导出一致性（同函数同参数）。
- **取图适配**：无桌面桥 + 非安全上下文 → `unsupported-insecure`；`getDisplayMedia` 成功时最终停止所有 track（成功/异常两条路径都测）；`NotAllowedError` → `cancelled`；其他异常 → `failed`；桌面桥缺失方法 → `bridge-unavailable`；桌面桥返回映射。
- **剪贴板适配**：桌面桥调用入参为 PNG data URL；Web 调用 `ClipboardItem` 且 MIME 为 `image/png`；失败抛错映射为失败文案；无 API 失败。
- **组件渲染/交互（React Testing Library + 指针事件模拟）**：
  - 拖选出选区后工具栏出现，尺寸标签正确；
  - 各工具可用指针画出标注，撤销/重做按钮启用状态变化；
  - 文字：点击弹出 textarea，输入中文（含 composition 事件）Enter 提交，Esc 取消本次文字且截图层仍在；
  - Esc 关闭不调用复制；Enter/双击/完成调用复制并关闭；复制失败保留悬浮层与标注并显示错误 toast；
  - 无选区时完成按钮 disabled、Enter 无操作；
  - 截图层打开时页面快捷键监听不收到键盘事件（stopPropagation）。
  - 注意 `globals: false`：多用例文件自行 `afterEach(cleanup)`。
- jsdom 无 canvas 实现：测试中用 stub `getContext` / `toBlob` 或把危险绘制放纯函数单测；组件测试可注入 canvas/renderer mock。

### 10.2 Electron 单测（vitest）

- `lib/screenshot.test.js`（注入 fake `desktopCapturer` / `screen` / `clipboard` / `nativeImage` / `systemPreferences`）：
  - 按 `display.id` 选中对应 screen source；显示尺寸乘 `scaleFactor`（含非整数 1.25）；
  - 无匹配源但仅一个源时兜底；多个源无匹配返回 `empty`；
  - macOS `getMediaAccessStatus('screen')` 为 `denied` / `restricted` 返回 `permission-denied` 且不调用 `desktopCapturer`；
  - macOS 空图归 `permission-denied`，其他平台归 `empty`；
  - 异常返回 `{ ok:false, code:'error' }` 不抛；
  - `writePngToClipboard`：非字符串 / 错误前缀 / 超长 / nativeImage 空 → 拒绝且不调用 `clipboard.writeImage`；合法 PNG data URL → `createFromDataURL` + `writeImage` 调用一次。
- 护栏测试（`*.guard.test.js`）：
  - preload 暴露 `captureScreen` / `writeClipboardImage` 且仍只通过 `contextBridge`；
  - main 注册 `screenshot:capture` / `screenshot:write-clipboard` 且使用 sender 校验；
  - `verify-asar.js` 的 `REQUIRED` 含 `lib/screenshot.js`（参与现有 asar 校验用例）。

### 10.3 手动验收（必须真环境）

- **Web localhost**（Chrome/Safari）：
  1. 任意页面按 Ctrl/Cmd+Shift+X → 浏览器弹共享屏幕选择 → 选择屏幕 → 进入冻结画面。
  2. 框选、移动、8 向调整、各标注工具、中文文字、马赛克、撤销/重做均正常。
  3. Enter/完成 → toast「截图已复制到剪贴板」；粘贴到系统截图/画图或本系统作答区，像素与选区一致、无缩放损失。
  4. Esc 取消不污染剪贴板；共享指示在抓帧后立即消失。
  5. 复制失败场景（拒绝剪贴板权限等）保留标注并提示；无选区 Enter 无效。
- **Web 非安全地址**（`http://192.168.x.x:5173`）：按快捷键提示 HTTPS / PC App 引导，不进入截图层、不请求共享。
- **Electron 开发态 + 打包态**（macOS 本机真机；Windows 如有环境）：
  1. 全屏 kiosk 学生页面按 Cmd/Ctrl+Shift+X → 无共享选择器，直接进入冻结画面；画面即整屏 1:1。
  2. Retina 屏导出分辨率与屏幕物理分辨率一致（2880×1800 级别），缩放/选区尺寸标注正确。
  3. 完成后系统剪贴板为 PNG，可跨应用粘贴（如预览、微信、本系统作答区）。
  4. 首次未授权 macOS 屏幕录制 → 出现明确引导文案；授权后重启/重试可用。
  5. 多显示器时截的是应用窗口所在屏。
  6. 恢复/退出 kiosk、单点登录、考试页等原有流程不受影响；preload 更新后需重启壳（在验收步骤说明）。
- 运行既有全量测试：`apps/web` 的 `npm test`、`apps/desktop` 的 `npm test`、类型检查/构建通过。

## 11. 边界与已知取舍

- Web 每次截图都可能弹出浏览器共享选择框（浏览器安全行为）；选择器内取消视为静默取消。
- Web 非 localhost/HTTPS 不支持完整截图（已确认仅提示限制，不做降级）。
- 手机/iPad 触屏没有快捷键，本期不提供入口按钮（非目标）；悬浮层仍支持 Pointer Events 触摸操作，但无法唤起。
- 截图层内不能滚动查看「整屏截图」超出视口的部分；Web 或非全屏窗口下整张画面按 contain 缩小显示，可框选任意区域，导出仍为原分辨率，只是屏幕上显示变小。
- 不做标注对象的选择/删除/移动（只能撤销/重做），不做文字再次编辑；这能覆盖绝大多数学情截图需求并显著降低状态复杂度。
- macOS 屏幕录制权限属于系统级授权，应用无法绕过；提示文案给出设置路径。
- 桌面壳旧的运行中实例（旧 preload）不具备新桥接口：提示重启 PC App，不静默失败。
- `data:` 图片用于在页面内显示截屏结果，不新增服务端上传/存储；截图内容留在本机内存与剪贴板，不发送到网络。
