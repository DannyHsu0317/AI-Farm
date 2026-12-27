# DESIGN.md · AI Farm 桌面端设计规范

> 版本：v1.11.x（`feat/desktop-ui-mascot`）  
> 方法来源：基于 **`ui-ux-pro-max`**（AI-Native UI，信息密度 `8/10`、动效 `3/10`）生成的设计方向，融合 **Linear** 的克制工具秩序（1px 细腻分割线、8px 栅格、等宽数字对齐、清晰状态点）与 **Apple HIG** 的温润表面层级（系统字体栈、原生 `color-scheme`、低干扰动效）。

---

## 1. 设计原则

1. **工具感 → 产品感，功能零变更**：强化视觉层级、状态反馈与卡片秩序，不改动任何云端 API、IPC 契约或数据格式。
2. **克制与可读性优先**：浅色奶油表面为默认，深色暖炭灰可选；拒绝炫目霓虹、厚重阴影或高饱和闪烁。
3. **8px 节奏与对齐**：所有容器内边距、卡片间距、顶部状态栏高度均遵循 8 的倍数（允许 4px 微调）。
4. **状态按事实表达**：红 / 黄 / 绿 / 蓝状态点与徽标必须来自真实状态数据，绝不伪造在线或虚假动画。
5. **安静的伙伴**：奶蛙吉祥物平时静止或极慢呼吸，仅在事件触发时短促动作（单次 `≤ 1s`），关闭后零 DOM / 零计时器开销。

---

## 2. 三层设计令牌（Primitive → Semantic → Component）

### 2.1 色彩令牌（Light 默认 / Dark 可选）

| 语义角色 | CSS 变量 | 浅色（默认） | 深色（可选） | 用途 |
| --- | --- | --- | --- | --- |
| 画布背景 | `--content-bg` | `#FDFBF6` | `#1D1C19` | 主工作区背景 |
| 侧栏背景 | `--sidebar-bg` | `rgba(241,239,232,.94)` | `rgba(36,35,31,.94)` | 左侧固定导航 |
| 卡片表面 | `--card-bg` | `#FFFFFF` | `#282722` | 卡片 / 弹窗 / 状态胶囊 |
| 主标题 | `--title` | `#2B2A26` | `#F4F1E8` | 页面标题、卡片标题 |
| 正文文本 | `--text` | `#3D3B35` | `#E9E6DC` | 正文、表格内容（对比度 ≥ 4.5:1） |
| 辅助文本 | `--sub` | `#6E6A60` | `#A7A295` | 次要说明、标签键名（强化对比度） |
| 分割线 | `--line` | `rgba(90,84,66,.12)` | `rgba(255,255,255,.10)` | 1px 卡片/导航边框 |
| 品牌橄榄绿 | `--olive` | `#7A8450` | `#9AA472` | 侧栏当前导航高亮（区别于主按钮） |
| 主操作蓝 | `--accent` | `#0A84FF` | `#0A84FF` | 主按钮、聚焦环、运行中状态 |
| 状态 · 运行中 | `--st-running` | `#0A84FF` | `#389BFF` | 队列运行中边框与状态点 |
| 状态 · 待确认 | `--st-pending` | `#FF9F0A` | `#FFB340` | 等待交接 / 人工确认 / 审批 |
| 状态 · 已完成 | `--st-done` | `#34C759` | `#4AD66D` | 完成、在线、健康 |
| 状态 · 失败/告警 | `--st-failed` | `#FF3B30` | `#FF6259` | 失败、卡死、紧急告警、红点徽标 |

> 主题切换通过 `<meta name="color-scheme" content="light dark">` + `:root { color-scheme: light dark; }` 与 `html[data-force="light|dark"]` 即时生效并持久化到 `localStorage('nb-theme')`。

### 2.2 字体与行高（中英文混排不跳行高）

- **系统字体栈**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`
- **等宽字体栈**：`ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`（配合 `font-variant-numeric: tabular-nums` 保证数字与时间列对齐）
- **统一行高**：正文与表格统一 `line-height: 1.5`，避免 CJK 与拉丁字符混排出现行高跳动。
- **严格字号层级**（由 `responsive.test.js` 持续断言）：
  - `--fs-page`: `24px`（页面 H1）
  - `--fs-sec`: `17px`（卡片 H2）
  - `--fs-name`: `15px`（成员名 / 队列卡标题）
  - `--fs-body`: `14px`（正文 / 导航 / 按钮）
  - `--fs-sm`: `12.5px`（键值行 / 表单说明）
  - `--fs-xs`: `11.5px`（提示文字 / 标签）
  - `--fs-badge`: `10px`（导航徽标）

### 2.3 间距、圆角与阴影（8px 栅格）

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--sp-1` | `4px` | 图标与文字内间距、微调 |
| `--sp-2` | `8px` | 紧凑间距、控件内边距基准 |
| `--sp-3` | `16px` | 卡片间距、栅格列距、页面标题下距 |
| `--sp-4` | `24px` | 卡片内边距、区块留白 |
| `--sp-5` | `32px` | 页面底部安全留白 |
| `--r` | `12px` | 统一卡片圆角 |
| `--r-sm` | `8px` | 按钮、输入框、胶囊圆角 |
| `--shadow` | `0 1px 2px rgba(80,74,58,.05), 0 6px 18px rgba(80,74,58,.05)` | 克制双层阴影（深色模式下降低透明扩散） |

---

## 3. 布局与核心视图结构

- **左侧固定导航**：
  - **核心视图**（5 项固定）：`任务`（含任务数与待确认红点）、`云端`（在线状态点）、`画面监测`（卡死/等待异常点）、`告警`（未确认告警红点）、`设置`。
  - **协作与资源**（完整保留既有入口）：派发区、运行区、成员管理、成员工作台、审核区、历史记录、MCP 工具、模型服务、项目资料库。
- **顶部全局状态栏**（数据仅复用现有状态，不新增接口）：
  - 执行器在线状态点、运行中任务数、待确认数、最新告警摘要（点击直达对应视图）。
- **核心页面换皮**：
  - **任务页**：KPI 汇总 + 状态色左侧边框队列卡片（运行蓝 / 待确认橙 / 完成绿 / 失败红）+ 完整任务清单表。
  - **云端页**：三栏状态卡片（执行器在线 / 本月用量与额度 / 连接与调度模式）+ 复用现有审批、告警、画面监测与执行器管理卡片。
  - **画面监测页**：复用 `#28` 缩略图 / 原生 `<dialog closedby="any">` 大图灯箱 / 20 张历史时间轴组件，顶部突出卡死/等待确认状态徽标。
  - **告警页**：统一列表 + 分段筛选（未确认 / 已忽略 / 历史）+ 图标区分卡死 / 等待确认 / 普通异常，支持确认（云端 API）与本地忽略/恢复。
  - **设置页**：外观主题 / 奶蛙吉祥物 / 云端令牌（永不明文）/ 成员接入 / 调度中心 / 备份与运行环境分组卡片。

---

## 4. 动效与无障碍规范

- **只动画合成层属性**：仅使用 `transform` 和 `opacity`，禁止动画 `width`/`height`/`top`/`left`/`margin`。
- **尊重系统减弱动态效果**：持续呼吸与转场动效均包裹在 `@media (prefers-reduced-motion: no-preference)` 中。
- **键盘可见聚焦环**：交互控件使用 `:focus-visible` 叠加 `3px` 外描边，禁用裸 `outline: none`。
- **模态灯箱与弹窗**：采用原生 `<dialog closedby="any">` 与 `<div aria-live="polite">`。

---

## 5. 奶蛙吉祥物系统规范（原材料包透明底抠图）

- **原材料与提取脚本**：源文件存放在 `docs/mascot/`（`README.md`、`base-front.webp`、`three-view.webp`、`outfits.webp`、`melancholic-cloud.webp`、`idle.mp4` 等），由 `ai_dispatch/scripts/extract-mascot-assets.py`（纯 Pillow + NumPy）自动抠出透明底 WebP 与 12 张透明 UI PNG 图标。已停用并移除旧 Blender 3D 球体建模目录（`ai_dispatch/assets/naiwa/3d/`）与全部表情系统。
- **资产清单（`assets/naiwa/mascot/*.webp`，10 张共 ~201 KB `< 2 MB`）**：
  - `base.webp`（待机托肚子）、`base_side.webp`（转身侧面）
  - 7 套敞口露肚服装：`home`（工装）、`cloud`（宇航服）、`screen`（侦探）、`alerts`（消防）、`settings`（睡衣）、`celebrate`（西装）、`night`（星星睡袍）
  - `melancholic.webp`（忧郁云端戴耳机坐木板待机场景）
- **交互与动效约束**：无表情系统；平时静止托肚子（`animationName === 'none'`）；仅在事件触发（换装 420ms 转身闪切侧面、点击轻呼吸一次 3.2s 参考 `idle.mp4`、告警轻颤、完成西装庆祝 2s、10 分钟空闲切换 `melancholic`）播放 CSS `transform`/`opacity` 动画（包裹于 `prefers-reduced-motion`）；深色模式沿用 `--icon-filter` / `--mascot-filter` 暖色柔光描边；关闭后零 DOM / 零定时器 / 零监听 / 零缓存。

---

## 6. iOS 灵动岛与 Live Activity 限制说明

- 使用 `ActivityKit` + `WidgetKit` 定义 `FarmLiveActivityAttributes`，显示运行中任务数、待确认数、告警数、任务名与状态摘要。
- **Apple 平台硬限制**：灵动岛上不支持直接执行业务确认/批准操作；点击灵动岛通过 `aifarm://console/confirm` 深链跳回 App 控制台待确认页。
- **推送限制**：在无 Apple Developer APNs 证书与推送中转前，仅使用前台 30 秒轮询更新本地 Live Activity 作为占位。
