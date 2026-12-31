# DESIGN.md · AI Farm 双端设计规范

> 版本 v1.16.0，本地待评审的双端任务与复核流程
> 方法来源：融合 **Apple HIG** 温润表面层级与渐进披露原则（`dickwu/apple-design-skill` 只读审计采纳）、**Linear** 的克制工具秩序（1px 分割线、8px 栅格、等宽数字对齐）以及 Windows 11 原生窗口体验（`titleBarOverlay` / Snap 分屏）。

---

## 1. 设计原则

1. **按任务导航**。Windows 本地项目任务与云端队列各自保留任务号和权限语义。iOS 显示授权工作区的云端任务，执行结果先经过人工复核。
2. **Apple 原则 Windows 原生落地**：移除 macOS 红黄绿交通灯；Windows 使用 `titleBarStyle: 'hidden'` + 原生 `titleBarOverlay`（高 `46px`，右侧预留 `144px` Snap 安全区，随深浅色同步）；非 Windows 平台使用 `frame: true` 原生窗框。
3. **8px 栅格与克制可读**：浅色奶油表面为默认，深色暖炭灰可选；胶囊/标签/状态条字号统一 **≥ `11.5px`（`var(--fs-xs)`）**，仅导航数字徽标保留 `10px`（`var(--fs-badge)`）。
4. **状态按事实与三维正交表达**：`config`（配置）> `connection`（连接）> `execution`（执行）；诚实门禁 `FAIL > UNMEASURED > PASS`；上游未就绪/异常时下游置灰标「受阻」；**主动停用 ≠ 故障**（`member_disabled` / `provider_disabled`，中性灰）；**历史失败与当前活动故障严格分离**。
5. **安静的伙伴**：奶蛙独立透明悬浮窗（四边无缝贴齐、悬停零裁切高亮、拖出站立露奶肚、跨模式单实例锁），关闭后零 DOM / 零计时器开销。

---

## 2. 三层设计令牌（Primitive → Semantic → Component）

### 2.1 色彩令牌（Light 默认 / Dark 可选）

| 语义角色 | CSS 变量 | 浅色（默认） | 深色（可选） | 用途 |
| --- | --- | --- | --- | --- |
| 画布背景 | `--content-bg` | `#FDFBF6` | `#1D1C19` | 主工作区背景 |
| 侧栏背景 | `--sidebar-bg` | `rgba(241,239,232,.94)` | `rgba(36,35,31,.94)` | 左侧导航与顶栏 |
| 卡片表面 | `--card-bg` | `#FFFFFF` | `#282722` | 卡片 / 弹窗 / 抽屉 |
| 主标题 | `--title` | `#2B2A26` | `#F4F1E8` | 页面标题、卡片标题 |
| 正文文本 | `--text` | `#3D3B35` | `#E9E6DC` | 正文、表格内容（对比度 ≥ 4.5:1） |
| 辅助文本 | `--sub` | `#6E6A60` | `#A7A295` | 次要说明、键名、停用/受阻态 |
| 分割线 | `--line` | `rgba(90,84,66,.12)` | `rgba(255,255,255,.10)` | 1px 边框与分割线 |
| 品牌橄榄绿 | `--olive` | `#7A8450` | `#9AA472` | 侧栏当前项高亮 |
| 主操作蓝 | `--accent` | `#0A84FF` | `#0A84FF` | 主按钮、聚焦环、运行中状态 |
| 状态 · 运行中 | `--st-running` | `#0A84FF` | `#389BFF` | 运行中边框与状态点 |
| 状态 · 待确认/UNMEASURED | `--st-pending` | `#FF9F0A` / `#8a5d00` | `#FFB340` / `#f5c542` | 待确认、未实测黄标 |
| 状态 · 已完成/PASS | `--st-done` | `#34C759` | `#4AD66D` | 完成、在线、健康 |
| 状态 · 失败/FAIL | `--st-failed` | `#FF3B30` | `#FF6259` | 活动故障、断连、紧急告警 |

### 2.2 字体与行高

- 系统字体栈：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif`
- 等宽字体栈：`ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`（配合 `tabular-nums`）
- 字号层级（由 `responsive.test.js` 持续断言）：
  - `--fs-page`: `24px`（页面 H1）
  - `--fs-sec`: `17px`（卡片 H2）
  - `--fs-name`: `15px`（成员名 / 队列卡标题）
  - `--fs-body`: `14px`（正文 / 按钮）
  - `--fs-sm`: `12.5px`（键值行 / 表单说明）
  - `--fs-xs`: `11.5px`（**全部胶囊 / 标签 / 三维状态条 / 顶栏控件下限**）
  - `--fs-badge`: `10px`（仅限导航角标数字）

### 2.3 间距与圆角（8px 栅格）

- `--sp-1`: `4px` · `--sp-2`: `8px` · `--sp-3`: `16px` · `--sp-4`: `24px` · `--sp-5`: `32px`
- `--r`: `12px`（卡片） · `--r-sm`: `8px`（按钮、输入框、胶囊）
- 布局宽度为 `sidebar = 184px`、`right-inspector = 264px`。详情栏默认收起，窄窗打开时从右侧浮出。

---

## 3. 桌面窗口与任务导航

- **单层 46px 顶栏 `#appTopbar`**：
  - 拆分 **本地执行器**（`#gsExecutor`）与 **云端**（`#gsCloud`）两个独立信号；
  - 健康态自动收敛（删除冗余 `#gsAlert`，`运行中`/`待确认` 为 0 时自动隐藏）；
  - 异常优先触发器 `#topbarExceptionBtn` + 下拉抽屉 `#topbarExceptionDrawer`：优先级 `执行器崩溃/云端断连 (10) > 画面卡死/待确认 (20) > 活动 FAIL (30) > 阻断级 UNMEASURED (40)`；
  - **6s 防抖（钳制 5–10s）+ trailing-edge 落稳刷新**；**故障指纹聚合**（合并同类异常显示 `×N`）；**忽略生命周期绑定故障恢复自动解除**（复发可重提醒）；每条异常支持 **定位 / 重试 / 忽略**。
- **五个一级入口，保留 14 个页面**。

  | 一级入口 | 当前组展开的功能 |
  | --- | --- |
  | 本地任务 | 派发与赛马、执行中、审核与批注、项目资料、历史记录 |
  | 云端队列 | 待审批与待复核视图、云端告警 |
  | 画面监测 | 截图预览与时间轴 |
  | 成员 | 成员工作台、成员项目启停 |
  | 设置 | 云端连接、模型服务、MCP 工具、外观与备份 |

- 本地任务每次显示清单、阶段或卡片中的一种。本地徽标只计当前项目待审核，云端徽标只计当前加载任务中的待审批和待复核。
- 云端执行结果按任务号读取，用户查阅结果后可在任务详情复核。桌面与 iOS 使用既有云端复核接口，退回前提示任务将重新进入队列。

---

## 4. 三维正交状态条 (`status3DStrip`)

- 统一覆盖 **成员卡**、**真实 Provider 卡**、**云端队列页** 与 **设置的云端连接块**（接入 `evaluateCloud3DStatus`）。
- 视觉语义：`dim-pass`（绿）、`dim-unmeasured`（黄）、`dim-fail`（红）、`dim-disabled`（中性灰，非故障）、`dim-blocked`（置灰降透明度，标「受阻」）。
- 历史失败记录以 title 说明与轻角标 `*` 提示，绝不污染当前活动故障红标。

---

## 5. 动效、无障碍与奶蛙悬浮窗

- 仅动画合成层属性（`transform` / `opacity`），尊重 `prefers-reduced-motion`。
- `:focus-visible` 外描边，模态灯箱采用原生 `<dialog closedby="any">`。
- 奶蛙悬浮窗资产见 `docs/mascot/` 与 `assets/naiwa/mascot/*.webp`（透明底抠图 WebP，无表情系统、无 Blender 3D）。
- iOS 灵动岛与 Live Activity 限制保持不变（只读深链跳回 App，无 APNs 时仅前台轮询占位）。

## 6. iOS 入口与状态

- 使用系统标签栏切换任务、画面和设置。任务页的「待处理」汇总待审批、待复核与开放告警，并应用当前工作区筛选。
- 任务详情显示结果，管理员可批准派发，授权工作区成员可确认复核。灵动岛设置归设置页，执行器状态归画面页。
- 国际化状态映射保留历史完成值。审批、执行、复核和告警分别从云端接口取得当前状态。
