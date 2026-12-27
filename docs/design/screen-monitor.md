# 画面监测（Screen Monitor）设计规格

> 状态：设计草案（仅设计文档，未实现代码）· 适用项目：AI Farm · 基线：`main` @ `d3901ba`（2026-12-27）
> 实现：Antigravity · 复核：Muse（按[第 5 节](#5-验收清单供-muse-复核勾选)逐项勾选）
> 本文只定义契约与验收口径；实现另开分支与 PR，不修改任何现有代码或部署配置。

## 1. 目标与非目标

### 1.1 核心原则：接口管状态，画面管兜底

- **接口是第一状态源**：任务是否排队、领取、运行、完成、失败、超时，只以云端队列服务的任务状态机、心跳、租约与 Watchdog 告警为准（`ai_dispatch/src/server/queue.js`、`watchdog.js`）。
- **画面只是兜底信号**：当接口显示任务仍在运行（`running`），但执行器所在桌面画面长时间没有变化，或画面停留在“等待人工确认 / 授权 / 继续”一类提示上时，画面监测补充一条告警，提醒人工查看。
- **画面不反向驱动状态**：截图与画面告警**不会**修改任务状态、不会取消/重试/改派任务、不会模拟点击或输入、不会自动放行审批。告警只进入现有 Watchdog 告警视图，由人判断后确认、标记误报或静音。
- 任务不在运行态时（`pending`、`claimed`、`done`、`failed`、`cancelled` 等），画面不变**不构成卡死告警**；没有新截图时也不猜测卡死（执行器离线、心跳超时由现有 Watchdog 负责）。

### 1.2 目标

| 编号 | 目标 | 通过标准（摘要） |
| --- | --- | --- |
| G1 | 受控采集与上报 | 仅当服务端与执行器**双方都显式开启**且工作区在允许列表内时，执行器才对正在执行的任务按周期或事件上报截图 |
| G2 | 隔离存储与只读查看 | 截图元数据与图片存于云端队列服务的数据目录；admin / member 按工作区隔离只读查看；executor 只能上报、不能读取 |
| G3 | 兜底检测 | 服务端按“感知哈希 + 连续时长”判定 `screen_frozen`，按关键词表判定 `screen_waiting_confirmation`；同任务同类型同证据在去重窗口内只留一条告警并累计次数 |
| G4 | 隐私与安全 | 默认关闭；截图限期保留（默认 7 天）并可清理；日志与错误响应绝不记录图片内容、base64、原始文本信号或令牌 |
| G5 | 可复核的差异说明 | 明确借鉴同类工具“把画面当状态佐证、提醒而非接管”的思路，明确不借鉴语音、实时串流、远程输入并逐项给出理由 |

### 1.3 非目标

| 编号 | 不做的事 | 说明 |
| --- | --- | --- |
| N1 | 实时画面串流 | 不提供 MJPEG / HLS / WebRTC / WebSocket 实时画面流；仅按周期/事件上传的单张截图 |
| N2 | 语音 | 不采集麦克风、不做语音识别、不做语音播报或语音指令 |
| N3 | 远程输入与操控 | 不模拟键鼠、不注入输入、不远程点击/审批/接管桌面；与现有 GUI 通道的 `observe / approved_step` 护栏一致 |
| N4 | 连续录屏 / 视频 | 不上传视频、不做屏幕录像 |
| N5 | 服务端 OCR 与全文留存 | 初版不做服务端 OCR、不保存识别全文；关键词只匹配执行器附带的可选短文本信号，且只落库命中的关键词 |
| N6 | 接入桌面工作台“屏幕截图”按钮 | `ai_dispatch/src/renderer/pages.js` 中现有 `shot` 动作保持“未接入”标注，不在本规格范围内；手动抓取如需要另行设计 |
| N7 | 改造只读监控服务与 APNs | `ai_dispatch/src/monitor/` 不新增截图端点；不新增 APNs 推送，沿用现有告警列表 |

### 1.4 系统边界与改动落点

| 组件 | 本规格中的角色 | 约束 |
| --- | --- | --- |
| `ai_dispatch/src/server/server.js` | **唯一**截图接收、保存、检测、读取服务；新增 `/api/screen/*` 路由；扩展 `/healthz` | 复用现有 Bearer 鉴权、角色与工作区规则、`{ok:false,error}` 错误格式、`readRawBody` 限额与并发上限、令牌桶限流、JSON 安全响应头 |
| `ai_dispatch/src/server/watchdog.js` | 扩展告警类型与字段（`screen_frozen`、`screen_waiting_confirmation`） | 沿用 `ALT-xxxx`、原子落盘、`/api/alerts` 列表与确认接口，保持旧告警兼容 |
| 建议新增 `ai_dispatch/src/server/screen.js`（含关键词表模块，如 `screen-keywords.js`） | 截图校验、存储、保留清理、哈希/关键词检测、去重与静音 | 落盘复用 `log-store.js` 的原子写工具；损坏备份重建，不阻塞队列 |
| `ai_dispatch/src/executor/`（建议新增 `screen-capture.js`） | 可选收集端：仅在本地显式开启且领到运行中任务时截图并上报 | 默认关闭；采集失败如实跳过，不伪造截图；不改任务执行主流程 |
| `ai_dispatch/src/monitor/` | 不参与本功能 | 保持只读、仅服务本机用户数据；iOS 原有只读监控页面不受影响 |
| `ai_dispatch/src/renderer/` + `src/preload.js` + `src/ipc.js` + `src/core/cloud.js` | 桌面端“云端队列”页新增“画面监测”卡片与告警联动；经主进程 IPC 代理读取 | 渲染层只拿展示所需数据，令牌只在主进程使用；不写本地缓存/日志 |
| `ios/AIFarmMonitor/` | 云端遥控台（由 `feat/ios-console` / PR #24 引入的 `ConsoleView.swift` 及 `CloudConsoleClient.swift`；若实现时已合并则以合并后结构为准，未合并则先合并或在其上增量实现）只读展示画面告警与截图 | 不提供上传、删除、清理、远程操控；沿用 Keychain 令牌、HTTPS 强制与后台隐私遮罩 |

## 2. 接口规格

### 2.1 通用约定

- **服务**：云端队列服务（`ai_dispatch/src/server/server.js` 的 `createCloudServer`），不是只读监控服务。
- **鉴权**：所有 `/api/screen/*` 与 `/api/alerts` 沿用 `Authorization: Bearer <token>`（`auth.js`）。令牌只允许出现在请求头，**不允许**出现在 URL 查询参数、Cookie 或日志中。
- **角色**（`auth.js`）：`admin`、`member`、`executor`；工作区为 `engineering`、`accounting`、`shared`（`core/workspaces.js`）。
- **成功响应**：`{ "ok": true, ... }`；**错误响应**：`{ "ok": false, "error": "<中文说明>" }`，HTTP 状态码为准。
- **JSON 响应头**（沿用现有 `JSON_HEADERS`）：`Content-Type: application/json; charset=utf-8`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`。
- **执行顺序**（供鉴权/开关用例对齐）：`401 鉴权` → `403 画面监测未开启` → `403 角色不符` → `405 方法不符` → 参数/图片校验（`400/413/415`）→ 资源可见性与状态校验（`404/403/409`）。其中请求体 `413` 在读体阶段先于字段解析返回；上报接口的完整校验顺序见 2.4 节。
- **限流与并发**：沿用按 IP 的令牌桶（默认 180 次/分钟，超限 `429` + `Retry-After: 60`）与并发请求体上限 20（超限 `503`）。截图上报额外按 `workerId`（即令牌 `memberId`）限流：默认 60 次/分钟，超限 `429`。

**角色 × 操作矩阵**

| 操作 | admin | member（本区 + shared） | executor（严格所属工作区） |
| --- | --- | --- | --- |
| `POST /api/screen/shots` 上报 | 允许（已开启工作区内的活动任务） | `403` | 允许（仅本人正在执行的本区/shared 活动任务） |
| `GET /api/screen/shots`、`GET /api/screen/shots/{id}`、`.../image` | 全部已开启工作区 | 仅“可访问工作区 ∩ 已开启工作区” | `403` |
| `POST /api/screen/prune` 清理 | 允许 | `403` | `403` |
| `POST /api/alerts/{id}/ack`（含画面告警误报/静音） | 允许 | 仅可访问工作区的画面告警 | `403`（沿用现有规则） |

**接口总览**

| 方法 | 路径 | 角色 | 用途 | 成功状态 |
| --- | --- | --- | --- | --- |
| `POST` | `/api/screen/shots` | executor、admin | 上报一张截图（JSON + base64 图片）并触发检测 | `201` |
| `GET` | `/api/screen/shots` | admin、member | 截图元数据列表（不含图片字节） | `200` |
| `GET` | `/api/screen/shots/{id}` | admin、member | 单张截图元数据 | `200` |
| `GET` | `/api/screen/shots/{id}/image` | admin、member | 读取图片二进制 | `200` |
| `POST` | `/api/screen/prune` | admin | 立即清理过期或指定截图 | `200` |
| `POST` | `/api/alerts/{id}/ack`（复用） | admin、member | 确认告警；画面告警额外支持误报标记与静音 | `200` |
| `GET` | `/healthz`（扩展） | 任意已鉴权身份 | 返回 `screenMonitor` 开关与阈值摘要 | `200` |

### 2.2 开关与配置

**默认关闭**：服务端未显式设置 `AI_FARM_SCREEN_ENABLED=1` 时，不创建截图存储目录、不执行检测；`/api/screen/*` 一律返回 `403`（`Forbidden: 画面监测未开启`）。开启必须**同时**提供 `AI_FARM_SCREEN_ENABLED=1` 与合法的 `AI_FARM_SCREEN_WORKSPACES`，否则按未开启处理并在启动时输出通用警告。

| 配置项（环境变量） | 默认值 | 取值与行为 |
| --- | --- | --- |
| `AI_FARM_SCREEN_ENABLED` | 未设置（关） | 仅值 `1` 视为开启；其他值均为关闭 |
| `AI_FARM_SCREEN_WORKSPACES` | 空 | 开启时必填；逗号分隔的 `engineering` / `accounting` / `shared` 子集；出现非法值或为空 → 保持关闭并警告 |
| `AI_FARM_SCREEN_RETENTION_DAYS` | `7` | 整数，限制在 `1–30`；非法值回退默认并警告 |
| `AI_FARM_SCREEN_FREEZE_SEC` | `90` | 整数秒，限制在 `30–1800`；非法值回退默认并警告 |
| `AI_FARM_SCREEN_FREEZE_HASH_DISTANCE` | `2` | 整数，限制在 `0–10`；汉明距离 ≤ 该值视为“画面未变化” |
| `AI_FARM_SCREEN_DEDUPE_SEC` | `600` | 整数秒，限制在 `30–86400`；同任务同类型同证据的去重窗口 |
| `AI_FARM_SCREEN_KEYWORDS_FILE` | `<dataDir>/screen/keywords.json` | 可选关键词覆盖文件；不存在时使用内置初版表（见 3.3） |
| `AI_FARM_SCREEN_CAPTURE`（执行器本机） | 未设置（关） | 仅值 `1` 时执行器才采集；服务端关闭时执行器收到 `403` 后停止重试 |
| `AI_FARM_SCREEN_INTERVAL_SEC`（执行器本机） | `15` | 整数秒，限制在 `5–300` |

- 测试可通过 `createCloudServer({ screen: { enabled, workspaces, ... }, now })` 注入等价配置与可控时钟；生产环境只读环境变量。
- 初版不提供在线修改开关/阈值/关键词的接口；运营变更通过服务端配置或 `keywords.json` 完成后重启生效。
- `/healthz` 新增**向后兼容**字段：`"screenMonitor": { "enabled": boolean, "retentionDays": number, "freezeThresholdSec": number, "dedupeWindowSec": number }`。关闭时 `enabled` 为 `false`，不暴露工作区清单、关键词表或文件路径。

### 2.3 截图元数据模型（Shot）

```json
{
  "id": "SHT-0001",
  "taskId": "Q-0001",
  "workspace": "engineering",
  "workerId": "executor-a",
  "capturedAt": 1798300800000,
  "receivedAt": 1798300800123,
  "expiresAt": 1798905600123,
  "mime": "image/png",
  "ext": "png",
  "sizeBytes": 184320,
  "width": 1280,
  "height": 720,
  "contentHash": "<64 位小写十六进制，图片字节的 SHA-256>",
  "perceptualHash": "<16 位小写十六进制，64 位 dHash>",
  "matchedKeywords": ["请确认"],
  "trigger": "interval"
}
```

- `id`：`SHT-` + 至少 4 位十进制序号（如 `SHT-0001`），持久化递增、不复用；服务端生成，严格按 `^SHT-\d{4,}$` 校验。
- `taskId`、`workspace`、`workerId`：以服务端任务记录为准；`workspace` 为任务所属工作区（缺省 `shared`）。
- `capturedAt`：客户端采集时间（毫秒）；`receivedAt`：服务端接收时间；`expiresAt = receivedAt + retentionMs`。
- `contentHash`：服务端对解码后图片字节计算 SHA-256；`perceptualHash`：客户端提供的 64 位 dHash，服务端只校验格式（`^[0-9a-f]{16}$`）并在检测中使用。
- `width` / `height`：可选，客户端自报的正整数（1–16384），仅用于展示，不参与鉴权或检测。
- `matchedKeywords`：仅来自固定关键词表的命中结果（见第 3.3 节），去重、按表内顺序排列；无命中为空数组。
- `trigger`：`interval`（默认） / `event` / `manual`。
- **绝不出现**在元数据中的内容：图片字节或 base64、`textSignals` 原文、命中片段、令牌、OCR 全文、错误堆栈。

### 2.4 上报截图 `POST /api/screen/shots`

- **角色**：`executor`（限本人当前领取/运行的所属工作区或 `shared` 任务）或 `admin`。
- **请求头**：`Authorization: Bearer <token>`、`Content-Type: application/json`。
- **请求体上限**：4 MiB（4,194,304 字节）；超过返回 `413`（在读体阶段拒绝）。单张图片上限 2 MiB（2,097,152 字节）。

**请求字段**

| 字段 | 类型 | 必填 | 说明与校验 |
| --- | --- | --- | --- |
| `taskId` | string | 是 | 非空，长度 ≤ 128；必须存在、对调用者可见、处于 `claimed` 或 `running`、且任务工作区已开启画面监测 |
| `imageBase64` | string | 是 | 纯 base64 或 `data:image/<png\|jpeg\|webp>;base64,` 前缀；解码失败 `400`；解码后 > 2 MiB `413` |
| `perceptualHash` | string | 是 | 16 位十六进制（64 位 dHash）；格式不符 `400`；统一转小写 |
| `mime` | string | 否 | `image/png` / `image/jpeg` / `image/webp`；若提供必须与实际 magic bytes 一致，否则 `415` |
| `capturedAt` | number | 否 | 毫秒时间戳；默认服务端当前时间；早于服务端当前时间 24 小时以上或晚于 60 秒以上 → `400` |
| `width`、`height` | number | 否 | 正整数 1–16384；非法 → `400` |
| `trigger` | string | 否 | `interval`（默认）/ `event` / `manual`；其他值 → `400` |
| `textSignals` | string[] | 否 | 最多 10 条、每条 ≤ 200 字符、元素必须为字符串；仅用于本次关键词匹配，**不落库、不返回、不写日志**；非法 → `400` |
| `workerId` | string | 否 | 若提供必须等于令牌 `memberId`，否则 `403`（与现有 `resolveBoundWorkerId` 一致） |

**服务端校验顺序**

1. 请求体为 JSON 对象（空体视为 `{}`，随后因缺 `taskId` 返回 `400`）。
2. 字段格式与图片解码、体积、magic bytes 校验（`400` / `413` / `415`）。
3. `queue.get(taskId)` 不存在 → `404`；`canViewTask(principal, task)` 为假 → `403`。
4. `task.workspace` 不在 `AI_FARM_SCREEN_WORKSPACES` → `403`（`Forbidden: 该工作区未开启画面监测`）。
5. 任务状态不是 `claimed` 或 `running` → `409`（`Conflict: 任务不在可上报状态`）。
6. 调用者为 `executor` 且 `task.workerId !== principal.memberId` → `403`（`Forbidden: 非当前执行器负责的任务`）。`admin` 不受此限。
7. 计算 `contentHash`、保存图片与元数据（先写临时文件再原子重命名；索引原子落盘）。
8. 执行第 3 节检测并生成/去重告警；任何一步失败不得留下半写入的元数据或图片。

**图片类型识别（magic bytes，不信任扩展名与 `mime` 字段）**

| 类型 | 判定 | `ext` |
| --- | --- | --- |
| PNG | 前 8 字节 `89 50 4E 47 0D 0A 1A 0A` | `png` |
| JPEG | 前 3 字节 `FF D8 FF` | `jpg` |
| WebP | 前 4 字节 `RIFF` 且第 8–11 字节 `WEBP` | `webp` |
| 其他（含 SVG、GIF、BMP、HTML） | 一律拒绝 `415` | — |

**请求示例**

```json
{
  "taskId": "Q-0001",
  "imageBase64": "<base64 或 data:image/png;base64,...>",
  "perceptualHash": "a1b2c3d4e5f60718",
  "mime": "image/png",
  "capturedAt": 1798300800000,
  "width": 1280,
  "height": 720,
  "trigger": "interval",
  "textSignals": ["确认", "是否继续当前操作？"]
}
```

**响应 `201`**

```json
{
  "ok": true,
  "shot": { "id": "SHT-0001", "taskId": "Q-0001", "workspace": "engineering", "workerId": "executor-a", "capturedAt": 1798300800000, "receivedAt": 1798300800123, "expiresAt": 1798905600123, "mime": "image/png", "ext": "png", "sizeBytes": 184320, "width": 1280, "height": 720, "contentHash": "<sha256>", "perceptualHash": "a1b2c3d4e5f60718", "matchedKeywords": ["是否继续"], "trigger": "interval" },
  "detection": {
    "alertsCreated": [],
    "alertsDeduped": ["ALT-0041"],
    "stableForSec": 0,
    "muted": false
  }
}
```

- `detection.alertsCreated`：本次新建的告警 ID；`detection.alertsDeduped`：本次被去重/静音命中的已有告警 ID；`stableForSec`：在任务 `running` 状态下当前“画面未变化段”的持续秒数（非运行态为 `0`）；`muted`：是否命中静音。
- 响应中不得出现 `textSignals`、图片 base64 或文件路径。

### 2.5 列表 `GET /api/screen/shots`

- **角色**：`admin`、`member`；`executor` 返回 `403`。
- **查询参数**

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `workspace` | 空 | 可选；非法值 `400`；非 admin 指定不可访问的工作区 `403`；结果再与“已开启工作区”取交集 |
| `taskId` | 空 | 可选；按任务精确过滤；未知任务或不可见任务只返回空列表（不泄露存在性） |
| `since` | 空 | 可选；毫秒时间戳（≥ 0 的整数），仅返回 `capturedAt >= since`；非法 `400` |
| `limit` | `50` | 与任务列表一致：`max(1, min(200, floor(Number(limit) || 50)))` |
| `offset` | `0` | `max(0, floor(Number(offset) || 0))` |

- 仅返回未过期截图（`expiresAt > now` 且文件存在），按 `capturedAt` 降序、`receivedAt` 降序、`id` 降序排列。
- 不返回图片字节；每条为 2.3 节完整元数据。

**响应 `200`**

```json
{
  "ok": true,
  "enabled": true,
  "shots": [ { "id": "SHT-0001", "...": "见 2.3 节" } ],
  "total": 1,
  "limit": 50,
  "offset": 0,
  "hasMore": false
}
```

### 2.6 单张元数据 `GET /api/screen/shots/{id}`

- **角色**：`admin`、`member`；`executor` 返回 `403`。
- `id` 经 URL 解码后必须匹配 `^SHT-\d{4,}$`，否则 `404`。
- 不存在、已过期或已被清理 → `404`；跨工作区 → `403`（与现有任务详情一致，不伪装成 `404`）。
- 响应 `200`：`{ "ok": true, "shot": { ...2.3 节元数据 } }`。

### 2.7 读取图片 `GET /api/screen/shots/{id}/image`

- **角色**：`admin`、`member`；`executor` 返回 `403`。权限与存在性判断同 2.6 节。
- 成功 `200` 返回原始图片字节，响应头固定为：

| 响应头 | 值 |
| --- | --- |
| `Content-Type` | 元数据中的 `mime`（仅 `image/png` / `image/jpeg` / `image/webp`） |
| `Content-Length` | 图片字节数 |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Content-Disposition` | `inline; filename="<shotId>.<ext>"` |

- 不发送 `ETag` / `Last-Modified`；不支持 `Range`（忽略并按 `200` 返回完整文件）；`HEAD` 及其他方法返回 `405`。
- 出错时返回 JSON 错误体（`sendJson`），不返回图片或文件路径。
- 实现必须通过索引中的元数据定位文件，**禁止**用请求段拼接路径；文件路径由 `workspace` 枚举值、服务端生成的 `id` 与 `ext` 组成。

### 2.8 清理 `POST /api/screen/prune`

- **角色**：仅 `admin`；其他角色 `403`；非 `POST` 返回 `405`。
- 请求体（可选 JSON 对象，字段均可省略）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `maxAgeDays` | number | > 0 且 ≤ 3650；删除 `receivedAt < now - maxAgeDays × 86400000` 的截图；非法 `400` |
| `taskId` | string | 可选；只清理该任务的截图；空字符串视为未提供 |
| `clearAll` | boolean | `true` 时清理全部工作区的全部截图；仅接受布尔 `true`，其他值 `400` |

- 三个条件都未提供时，等价于清理全部已过期截图（`expiresAt <= now`）。`clearAll: true` 时忽略 `maxAgeDays` 与 `taskId`；同时提供 `maxAgeDays` 与 `taskId` 时按交集清理（仅该任务中超过天数的截图）。
- 响应 `200`：`{ "ok": true, "deletedShots": 3, "deletedFiles": 3, "freedBytes": 552960 }`（文件删除失败时 `deletedFiles` 可小于 `deletedShots`，元数据仍移除，孤立文件由清扫兜底）。
- 清理截图**不删除**历史告警；告警中对已清理截图的引用在查看时按 `404` 如实提示。

### 2.9 复用 `POST /api/alerts/{id}/ack`（误报与静音）

- 现有接口、角色与工作区校验不变；请求体新增两个**仅对画面告警生效**的可选字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `falsePositive` | boolean | `true` 表示人工判定为误报，写入告警字段 `falsePositive: true`；默认 `false` |
| `muteMinutes` | number | 整数 `1–1440`；设置后对该告警的 `taskId + kind` 静音至 `now + muteMinutes × 60000`；非法值 `400`（仅当目标为画面告警时校验） |

- 非画面告警忽略这两个字段，行为与现在完全一致。
- 成功响应在现有 `{ "ok": true, "alert": {...} }` 基础上可选增加 `"mute": { "taskId": "Q-0001", "kind": "screen_frozen", "until": 1798302600000 }`；告警对象新增 `falsePositive`（boolean）与 `muteUntil`（number|null）。
- 告警已确认时仍返回 `409`（现有语义）。静音只影响新告警生成，不改变任务或已有截图；静音记录持久化在画面索引中，过期后由清扫任务移除。

### 2.10 告警模型扩展（Watchdog）

在 `watchdog.js` 的 `ALERT_KIND` 中新增：

| kind | 默认 severity | 触发条件 |
| --- | --- | --- |
| `screen_frozen` | `high` | 任务 `running`，画面稳定段持续 ≥ `AI_FARM_SCREEN_FREEZE_SEC`（见 3.2） |
| `screen_waiting_confirmation` | `warning` | 活动任务截图的可选文本信号命中关键词表（见 3.3） |

画面告警在现有字段（`id`、`kind`、`severity`、`status`、`taskId`、`workspace`、`workerId`、`reason`、`message`、`createdAt`、`acknowledgedAt`、`acknowledgedBy`、`note`）之外新增：

| 字段 | 说明 |
| --- | --- |
| `source` | 固定 `"screen"`；旧告警无此字段 |
| `shotId` | 最近一次关联截图 ID；第一张为 `firstShotId`，最近一张为 `lastShotId` |
| `evidenceKey` | 去重证据键：`screen_frozen` 为稳定段参考 `perceptualHash`；`screen_waiting_confirmation` 为命中的关键词按表内顺序以 `|` 连接（如 `请确认` 或 `are you sure|confirm`） |
| `occurrences` | 窗口内累计命中次数，首次为 `1`，每次被去重时 +1 |
| `lastSeenAt` | 最近一次命中时间；首次等于 `createdAt` |
| `falsePositive` | 默认 `false`；误报确认后为 `true` |
| `muteUntil` | 最近一次静音到期时间，默认 `null` |

- 画面告警统一 `requiresHumanAction: true`、`autoRerunBlocked: false`、`sideEffectTask: false`。
- 文案模板（不含用户原文）：
  - `screen_frozen`：`message` = `任务 Q-0001 画面连续 90 秒无变化（疑似卡死）`（秒数为实际 `stableForSec` 向下取整）；`reason` = `screen_frozen`。
  - `screen_waiting_confirmation`：`message` = `任务 Q-0001 画面命中等待确认关键词：请确认`（多个关键词以 `、` 连接，整体按现有规则截断至 500 字符）；`reason` = `screen_waiting_confirmation`。
- 现有 `GET /api/alerts`、`GET /healthz` 的 `openAlerts` 计数、桌面端与 iOS 告警列表**自动纳入**画面告警，无需新增查询路径；`GET /api/alerts?taskId=` 可用于按任务联查。

### 2.11 错误码总表

| HTTP | 场景 | 响应 `error` 示例 |
| --- | --- | --- |
| `400` | JSON 非法/非对象；缺 `taskId`；`imageBase64` 非法；`capturedAt` 越界；`perceptualHash` 格式错；`width`/`height`/`trigger`/`textSignals` 非法；`workspace`、`since`、`limit` 等参数无效；清理或误报字段非法 | `请求体不是合法的 JSON` / `缺少 taskId` / `图片数据不是合法的 base64` / `perceptualHash 格式无效` / `workspace 参数无效` |
| `401` | 缺少/无效/过期令牌；不支持 OAuth 访问令牌（仅 Bearer 成员令牌） | `Unauthorized: 缺少或无效的 Bearer 令牌` |
| `403` | 画面监测未开启；角色不符；跨工作区读取/确认；任务不在已开启工作区；executor 非当前执行器；`workerId` 与令牌不符；member 上报；非 admin 清理 | `Forbidden: 画面监测未开启` / `Forbidden: executor 令牌无权读取截图` / `Forbidden: 无权访问其他工作区的截图` |
| `404` | 截图不存在/已过期/已清理/ID 格式非法；任务不存在；接口不存在 | `截图不存在：SHT-9999` |
| `405` | 方法不符（含对图片端点使用 `HEAD`/`POST`） | `Method Not Allowed` |
| `409` | 上报时任务不在 `claimed`/`running`；告警已确认 | `Conflict: 任务不在可上报状态` |
| `413` | 请求体 > 4 MiB；解码后图片 > 2 MiB | `请求体超过 4194304 字节上限` / `图片超过 2097152 字节上限` |
| `415` | 图片类型不在 PNG/JPEG/WebP；magic bytes 不匹配；`mime` 与实际类型不一致 | `Unsupported Media Type: 仅支持 PNG、JPEG、WebP 截图` |
| `429` | 触发 IP 通用限流、鉴权失败限流或上报 worker 限流 | `Too Many Requests`（带 `Retry-After: 60`） |
| `500` | 内部错误（含落盘失败回滚） | `服务器内部错误`（不泄露堆栈或路径） |
| `503` | 并发读取请求体超过 20 | `并发请求过多，请稍后重试` |

### 2.12 存储位置、保留与容量策略

- **根目录**：`<dataDir>/screen/`，`dataDir` 为云端队列服务现有数据目录（`bridge.resolveUserDataDir()` 或 `options.dataDir`；位于用户数据目录/部署数据目录，仓库外，`.gitignore` 已排除 `data/` 与 `screenshots/`）。
- **目录布局与权限**：
  - `<dataDir>/screen/index.json`：索引（`schemaVersion: 1`、`seq`、`shots`、`mutes`），原子写（临时文件 + `fsync` + 重命名），文件 `0600`；
  - `<dataDir>/screen/images/<workspace>/<shotId>.<ext>`：图片文件，目录 `0700`、文件 `0600`（Windows 上为尽力而为的 chmod）；
  - `<dataDir>/screen/keywords.json`：可选关键词覆盖文件，仅管理员在服务器上维护，不随仓库提交。
- **保留期**：默认 7 天（`AI_FARM_SCREEN_RETENTION_DAYS`，1–30）；`expiresAt = receivedAt + retentionMs`。过期截图不再出现在列表、元数据与图片接口（`404`）。
- **自动清理**：复用服务 `sweep` 定时器（默认每 10 秒）与启动时执行：删除过期元数据与图片文件、清理过期静音记录、清理超过保留期且无元数据引用的孤立图片文件。删除失败只输出通用警告（含 `shotId`，不含路径内容以外的敏感信息）。
- **容量上限（常量，防止磁盘被写满）**：

| 上限 | 默认 | 触发时行为 |
| --- | --- | --- |
| 单张图片 | 2 MiB | 拒绝 `413` |
| 单次请求体 | 4 MiB | 拒绝 `413` |
| 单任务截图数 | 200 | 上传新图后淘汰该任务最旧截图（元数据 + 文件），输出通用警告 |
| 全部截图数 | 2000 | 上传新图后淘汰全局最旧截图 |
| 单工作区图片总字节 | 256 MiB | 淘汰该工作区最旧截图直至低于上限 |

- **损坏恢复**：`index.json` 损坏时按现有 Watchdog 模式备份为 `index.json.corrupt-<ts>-<hex>`、重建空索引并输出警告，不阻塞 `queue.json` 与告警存储；索引中指向缺失文件的记录在加载时剔除并警告。索引写入失败时回滚内存状态、尽力删除刚写入的图片并返回 `500`。
- **旧告警保留**：截图被清理后相关告警仍保留在 Watchdog 中，直至按现有告警上限淘汰。

### 2.13 执行器上报契约（客户端侧）

- **开启条件**：执行器本机设置 `AI_FARM_SCREEN_CAPTURE=1`，且使用所属工作区的 `executor` 令牌；未开启时执行器**不截图、不上传**。
- **采集时机**：仅对自身 `claim` 成功且处于 `running` 的任务，每 `AI_FARM_SCREEN_INTERVAL_SEC`（默认 15 秒，5–300）采集一次；可另在任务开始、结果提交前各补一张 `event` 截图。任务结束、租约释放或收到停止信号后立即停止采集并清理定时器。
- **采集内容**：优先仅采集该任务关联的窗口/桌面区域；无法限定窗口时按全屏采集并在文档中说明。上传前本地降采样/压缩，使单图 ≤ 2 MiB（建议长边 ≤ 1280）；本地计算 64 位 dHash（9×8 灰度差分的 64 位）；可选提取窗口标题/对话框短文本作为 `textSignals`（只放短文本，不传 OCR 全文、不传剪贴板）。
- **失败策略**：
  - 截图失败（锁屏、无桌面会话、依赖不可用）→ 跳过本次并输出通用警告 `screen capture unavailable`，**不伪造**截图或哈希；
  - `403` 未开启/无权 → 本任务内停止重试；
  - `413` → 本次丢弃（至多尝试一次更高压缩），不无限重试；
  - `429` / `503` → 跳过本次，按下一周期或至少 30 秒退避；
  - `401` → 停止本轮上报并输出鉴权失败警告（不回显令牌）。
- **日志**：执行器只记录 `shotId`、`taskId`、`sizeBytes`、HTTP 状态等摘要；绝不记录图片字节、base64、`textSignals` 原文或令牌。

## 3. 检测规则

### 3.1 评估输入与时机

- 检测只在**新截图成功保存后**同步评估该截图对应任务，不在后台对旧截图反复扫描；`sweep` 只做过期清理、静音过期与容量维护。
- 输入：本次截图与同任务“稳定段参考截图（首张）”、服务端接收时间 `receivedAt`、任务当前状态与执行轮次标识（`workerId`、`attempts`、`claimedAt`）、关键词表、可选 `textSignals`（仅在内存中用于匹配后立即丢弃）。
- 稳定段状态按 `taskId` 保存在内存中；服务重启后从下一张截图重新累计，不会凭旧截图立即生成卡死告警；已生成告警的去重窗口从持久化的告警记录恢复。
- 两个检测器独立评估，可同时命中；结果只用于生成/去重告警，不改变任务状态。

### 3.2 卡死检测（`screen_frozen`：哈希 + 时长）

**哈希定义**

- `contentHash` = 图片字节的 SHA-256（64 位小写 hex）。
- `perceptualHash` = 64 位 dHash（16 位小写 hex）。汉明距离 `hamming(a, b)` = 两个 64 位值异或后二进制中 1 的个数。
- “画面未变化”判定：`contentHash` 完全相同，或 `hamming(referenceHash, currentHash) ≤ AI_FARM_SCREEN_FREEZE_HASH_DISTANCE`（默认 `≤ 2`）。

**算法（对任务 T 的新截图 S，服务端时间 `now = S.receivedAt`）**

1. 若 `T.status !== "running"`：清除 T 的内存稳定段状态，`stableForSec = 0`，本次**不**产生卡死候选。
2. 若 `T.status === "running"`：
   - 稳定段状态绑定 `(workerId, attempts, claimedAt)`；与当前任务任一不一致（换执行器、重新领取、重试轮次变化）→ 丢弃旧状态按“无稳定段状态”处理。
   - 无稳定段状态（首张或上一段已重置）→ 新建稳定段：`reference = S.perceptualHash`、`stableSince = now`、`stableCount = 1`。
   - 否则与稳定段**参考截图（首张）**比较：若 `contentHash` 相同或 `hamming(reference, S.perceptualHash) ≤ 距离阈值` → 保持 `stableSince`，`stableCount += 1`；否则以 S 开启新稳定段（`reference = S.perceptualHash`、`stableSince = now`、`stableCount = 1`）。
   - `stableForSec = floor((now - stableSince) / 1000)`。
   - 若 `stableCount ≥ 2` 且 `now - stableSince ≥ freezeThresholdSec × 1000` → 产生 `screen_frozen` 候选，`evidenceKey = reference`；否则不产生候选。
3. 候选进入 3.4 节的去重/静音判定，通过后调用 Watchdog 记录告警。
4. 与稳定段参考图比较（而不是只与上一张比较）是为了避免画面逐步缓慢变化时“每一步都像没变”而无限累计。

**判定边界**

| 情形 | 结果 |
| --- | --- |
| 任务 `running`，t0 与 t0+45s、t0+90s 三张 pHash 相同（默认阈值 90s） | t0+90s 的上报产生 `screen_frozen`（`stableForSec ≥ 90`） |
| 任务 `running`，两张截图间隔 120 秒、pHash 相同 | 第二张即满足时长（`stableCount = 2` 且 `stableForSec = 120`）→ 产生候选 |
| 任务 `claimed` 但未 `running` | 不产生卡死候选，稳定段清零 |
| 任务 `running`，第三张 pHash 与参考图距离 > 阈值 | 重置稳定段，不产生候选 |
| 任务 `running` 但执行器不再上报截图 | 不产生新的卡死告警；执行器离线/租约超时由现有 Watchdog 负责 |
| 告警后画面持续不变并继续上报 | 去重窗口内只累计 `occurrences`；窗口外且仍满足条件时新建一条告警 |
| 任务结束后重新执行同一 `taskId`（重新领取或重试） | `attempts` / `claimedAt` / `workerId` 变化触发重置，下次上报重新累计，不继承旧稳定段 |

### 3.3 等待确认检测（`screen_waiting_confirmation`：关键词表）

**匹配输入**：上报请求中的可选 `textSignals`（如窗口标题、对话框短文本、本地 OCR 片段）。服务端**不做 OCR**；未提供 `textSignals` 时不产生该告警，也不猜测关键词。原始 `textSignals` 只在内存中参与匹配，匹配结束后立即丢弃。

**匹配规则**

- 预处理：对每条信号做 Unicode NFKC 归一化并去掉首尾空白；空串忽略。
- 中文（CJK）关键词：按**子串**匹配。
- 英文/ASCII 关键词：忽略大小写；按**整词边界**匹配——关键词以 `[A-Za-z0-9_]` 开头时左侧加 `\b`，以 `[A-Za-z0-9_]` 结尾时右侧加 `\b`（例如 `confirm` 不命中 `confirmed`，`continue?` 命中 `Continue?`）。
- 命中结果按表内顺序去重收集为 `matchedKeywords`（只保存关键词本身，不保存命中片段或上下文）。
- 任一关键词命中即产生 `screen_waiting_confirmation` 候选，`evidenceKey` = 命中的关键词按表内顺序以 `|` 连接。评估只发生在本规格允许上报的活动任务（`claimed` / `running`）截图上；任务结束后的旧截图不会被重新评估。

**初版关键词表（中英文各 10 个，写在代码默认值中）**

| 序号 | 中文关键词 | 英文关键词（忽略大小写、整词边界） |
| --- | --- | --- |
| 1 | 请确认 | are you sure |
| 2 | 是否继续 | confirm |
| 3 | 等待确认 | allow access |
| 4 | 需要授权 | permission |
| 5 | 是否允许 | approve |
| 6 | 确认执行 | waiting for input |
| 7 | 是否同意 | waiting for confirmation |
| 8 | 权限请求 | continue? |
| 9 | 请人工确认 | requires approval |
| 10 | 点击继续 | click to continue |

**维护与覆盖规则**

- 默认表随代码维护；运营可通过 `<dataDir>/screen/keywords.json` 覆盖，格式：`{ "zh": ["..."], "en": ["..."] }`。
- 文件存在时**整体替换**内置表（不合并）；校验：`zh`、`en` 均为数组，各 1–50 项，每项为 2–40 个字符的非空字符串、不含控制字符、不区分大小写去重；非法文件在启动时输出通用警告并回退内置表，不影响服务启动。
- 关键词表属于通用界面用语；不得把真实业务原文、公司名称、人名、账号或金额写入默认表或提交到仓库。

### 3.4 告警去重与静音窗口

**去重键**：`(taskId, kind, evidenceKey)`。

- `screen_frozen`：`evidenceKey` = 稳定段参考 `perceptualHash`。
- `screen_waiting_confirmation`：`evidenceKey` = 命中的关键词按表内顺序以 `|` 连接。

**判定流程（`now` = 本次截图 `receivedAt`）**

1. **静音优先**：若 `(taskId, kind)` 存在未到期的静音（`muteUntil > now`）→ 不创建新告警、不累计 `occurrences`；`detection.muted = true`；若存在同 `(taskId, kind, evidenceKey)` 的最近告警，将其 ID 放入 `alertsDeduped`。
2. **窗口去重**：查找同 `(taskId, kind, evidenceKey)` 且 `createdAt` 最新的告警；若 `now - createdAt < dedupeWindowSec × 1000`（默认 600 秒 = 10 分钟）→ 不创建新告警，将该告警的 `occurrences += 1`、`lastSeenAt = now`、`lastShotId = shot.id`、`shotId = shot.id` 并持久化，ID 放入 `alertsDeduped`。无论该告警当前是 `open` 还是 `acknowledged`，窗口内均去重。
3. **新建告警**：否则通过 `WatchdogStore` 新建一条画面告警（`occurrences = 1`、`lastSeenAt = now`、`firstShotId = lastShotId = shot.id`），ID 放入 `alertsCreated`。

**边界**

| 情形 | 结果 |
| --- | --- |
| 同一任务同一画面持续不变，每 15 秒上报一次 | 首次告警后 10 分钟内不再新建，`occurrences` 递增；满 10 分钟后若仍满足条件，新建一条并重新累计 |
| 同一任务同一关键词命中，但 10 分钟内画面换了另一处相同关键词 | 同 `evidenceKey` → 仍去重 |
| 同一任务关键词从 `请确认` 变为 `是否继续` | `evidenceKey` 不同 → 新建一条 |
| 不同任务命中相同关键词或同样卡死 | `taskId` 不同 → 各自独立告警 |
| 一条告警被确认并设置 `muteMinutes: 30` | 30 分钟内该任务该类型的新候选被静音；其他类型、其他任务不受影响 |
| 静音到期后再次满足条件 | 按窗口去重正常评估；若旧告警已超出窗口则新建，否则累计 |

### 3.5 误报与漏报处理

- **只提醒，不改状态**：任何画面告警都不得触发任务取消、重试、改派、自动点击或审批；告警确认/误报/静音只影响告警记录与后续告警生成。
- **误报处理**：
  1. 人工在桌面端/iOS 确认告警（`POST /api/alerts/{id}/ack`），在 `note` 写明原因；必要时传 `falsePositive: true` 标记误报，供后续统计与复核。
  2. 需要临时降噪时传 `muteMinutes`（1–1440）静音该任务该类型；静音不是永久关闭，也不会删除截图。
  3. 系统性误报由管理员调整服务端配置并重启：卡死误报 → 调高 `AI_FARM_SCREEN_FREEZE_SEC`（如 90 → 180）或调低 `AI_FARM_SCREEN_FREEZE_HASH_DISTANCE`（如 2 → 1）；关键词误报 → 从 `keywords.json` 移除/收窄过宽关键词。
  4. 标记误报不会删除已有截图与告警记录；历史告警以 `falsePositive` 字段区分。
- **漏报处理**：新界面文案未命中 → 向 `keywords.json` 追加关键词（重启生效，保持整词边界与长度校验）；界面有轻微动画导致哈希抖动漏报 → 在 `0–3` 内适当调高 `AI_FARM_SCREEN_FREEZE_HASH_DISTANCE`；上报间隔过长 → 调小执行器 `AI_FARM_SCREEN_INTERVAL_SEC`。
- **不通过放宽隐私边界来降误报**：不得把 OCR 全文上传服务端、不得把原始文本信号落库或写日志来“辅助排查”。

### 3.6 规则汇总表（实现对照）

| 规则 | 数值/默认 | 配置来源 |
| --- | --- | --- |
| 稳定判定 | `contentHash` 相同或 `hamming(reference, current) ≤ 2` | `AI_FARM_SCREEN_FREEZE_HASH_DISTANCE` |
| 卡死持续时长 | 90 秒（服务端 `receivedAt` 差值） | `AI_FARM_SCREEN_FREEZE_SEC` |
| 最少截图数 | 2（稳定段首张 + 当前张） | 常量 |
| 关键词表 | 中文 10 + 英文 10 | 代码默认 / `keywords.json` 整体覆盖 |
| 去重窗口 | 600 秒 | `AI_FARM_SCREEN_DEDUPE_SEC` |
| 静音上限 | `muteMinutes` 1–1440 | 请求字段 |
| 保留期 | 7 天 | `AI_FARM_SCREEN_RETENTION_DAYS` |
| 单图 / 请求体 | 2 MiB / 4 MiB | 常量 |
| 保留上限 | 单任务 200 张、全局 2000 张、单工作区 256 MiB | 常量 |

## 4. 隐私与安全

### 4.1 风险与原则

- **风险**：屏幕截图可能包含公司/业务信息、客户资料、账号与金额、聊天内容、凭据或其他敏感画面；一旦默认采集、长期保存、跨区可见或进入日志，泄露影响远大于普通任务元数据。
- **原则**：默认关闭、显式配置开启；最小采集（只对运行中任务周期抓取、优先单窗口）；限期保留；按工作区隔离；日志禁记；按需查看（列表不返回图片，点开才取图）；不进入版本库与测试夹具。
- 画面监测是**只读兜底**，不是远程桌面、不是录屏、不是员工行为审计工具；启用前需由部署方按当地法规与内部制度完成告知与授权。

### 4.2 默认关闭与显式开启

- 服务端：必须同时设置 `AI_FARM_SCREEN_ENABLED=1` 与 `AI_FARM_SCREEN_WORKSPACES`（显式列出工作区子集）；只开服务端不配置工作区、或配置非法 → 保持关闭并输出通用警告。关闭状态下不创建存储目录、不运行检测、不产生任何新告警。
- 执行器端：必须设置 `AI_FARM_SCREEN_CAPTURE=1`；默认不导入采集逻辑、不截屏。服务端返回未开启/无权时执行器停止重试。
- 建议按工作区最小授权：仅把确需监测的工作区写入 `AI_FARM_SCREEN_WORKSPACES`（例如只开 `engineering`，不开 `accounting`）。
- 开关不提供远程/在线修改接口，避免通过泄露令牌直接打开隐私采集。

### 4.3 存储位置、权限与保留

- 仅保存在云端队列服务的数据目录 `<dataDir>/screen/`；不写入仓库工作区、不写入 `queue.json`、不写入桌面端/执行器本地磁盘（执行器只在内存中持有当前截图并上传）。
- 目录 `0700`、文件 `0600`（Windows 尽力而为）；索引原子写，损坏时备份并重建，备份同样按敏感文件对待，到期由运维清理。
- 默认保留 7 天（可配 1–30 天）；过期后接口不可见（`404`）并由定时清扫与启动清扫删除文件与元数据；管理员可调用 `/api/screen/prune` 立即清理（支持按任务、按天、全部）。
- 容量上限（单任务 200 张、全局 2000 张、单工作区 256 MiB）自动淘汰最旧截图，避免无限堆积。
- 清理截图不删除告警元数据；告警中只保留 `shotId` 与通用文案，不含图片内容或原始文本信号。

### 4.4 访问隔离

- 沿用现有 `auth.js` + `workspaces.js` + `canViewTask`：
  - `admin`：可读取所有已开启工作区的截图与告警，可清理、可上报；
  - `member`：只读“可访问工作区（本区 + `shared`）∩ 已开启工作区”的截图与告警，可确认/标记误报/静音本区画面告警，不能上报、不能清理；
  - `executor`：只能向**本人正在执行**的、属于已开启工作区的任务上报截图；不能列目录、不能看元数据、不能取图、不能确认告警、不能清理。
- 跨工作区访问单张截图/图片返回 `403`（与现有任务接口一致）；`workspace` 查询参数对非 admin 越权返回 `403`，非法值 `400`。
- 图片读取仅认索引中的服务端生成 ID，不接受任何路径片段；`SHT-` 格式校验 + 枚举工作区 + 服务端扩展名共同防止路径穿越。
- 令牌只在 `Authorization` 请求头传递；图片 URL 不携带令牌；桌面端令牌只在主进程使用（`safeStorage` 加密保存，沿用 `cloud.js`），渲染层通过 preload 白名单 IPC 获取展示所需数据，不接触令牌明文。

### 4.5 日志与错误脱敏

- **禁止记录**：图片字节或 base64、`textSignals` 原文、命中上下文/OCR 文本、`Authorization` 头、令牌、`keywords.json` 内容、索引或图片的绝对路径。
- **允许记录**：`shotId`、`taskId`、`workspace`、`workerId`、HTTP 状态、`sizeBytes`、`mime`、告警 ID/类型、命中的通用关键词（来自固定表）、`falsePositive`、通用错误摘要。
- 具体落点：
  - 云端队列服务：不新增访问日志文件；启动/运行警告只含通用说明与 `shotId`/`taskId`/告警 ID；错误响应对 `500` 统一返回 `服务器内部错误`，绝不回显请求体、堆栈或文件路径；`400/403/413/415/409` 的错误信息不包含 `textSignals` 或图片数据。
  - 桌面端：`logger.record` 只记录动作摘要（如 `查看截图 SHT-0001`、`确认画面告警 ALT-0041（误报）`），不记录图片数据或令牌；渲染层不把图片写入 `localStorage`、IndexedDB 或磁盘缓存。
  - 执行器：只记录上报摘要与 HTTP 状态，不记录截图内容、base64、`textSignals` 原文或令牌。
  - iOS：不把截图写入相册、Documents 或磁盘缓存（沿用 `URLSessionConfiguration.ephemeral` 与 `reloadIgnoringLocalAndRemoteCacheData`）；不打印响应体或令牌。
- 测试用哨兵串：验收时在 `textSignals` 中放入不命中关键词的唯一标记（如 `SENTINEL-RAW-SIGNAL`），确认索引、告警、所有日志与响应中均不出现该标记。

### 4.6 图片内容与格式安全

- 仅接受 PNG / JPEG / WebP，按 magic bytes 判定；明确拒绝 SVG（可含脚本）、HTML、GIF、BMP 等。
- 图片响应固定 `Content-Type` 白名单值 + `X-Content-Type-Options: nosniff` + `Cache-Control: no-store` + `Referrer-Policy: no-referrer` + `Content-Disposition: inline`，不以 HTML 方式内联渲染。
- 服务端不解码图片，避免解析器漏洞与解压炸弹；体积在解码 base64 前按长度粗检、解码后精确检查（≤ 2 MiB），请求体 ≤ 4 MiB。
- 元数据（`taskId`、`workerId`、`matchedKeywords` 等）在桌面端与 iOS 展示时必须转义（桌面端沿用 `esc()`，iOS 使用原生 `Text`），不得拼接为 HTML 或脚本。
- 不提供缩略图生成服务（避免服务端图片解码）；列表只显示元数据，点击“查看”才请求原图。
- 桌面端截图查看器与 iOS 截图页均需带无障碍标签（如“任务 Q-0001 在 2026-12-27 10:00 的截图”），标签中不含画面内容。

### 4.7 测试与仓库卫生

- 新测试（建议 `ai_dispatch/tests/screen.test.js`，并加入 `package.json` 的 `test` 脚本）只使用程序合成的极小图片字节（如 1×1 或数像素的 PNG/JPEG/WebP 头 + 数据），**禁止**提交真实截图、真实桌面画面或含真实业务信息的 fixture。
- `.gitignore` 已排除 `data/`、`screenshots/`、`*.log`、`*.corrupt-*`，保持现状即可；不得为测试方便把 `screen/` 目录纳入版本库。
- 文档、提交信息、PR 描述与测试中不得出现真实域名/IP、主机名、令牌、个人绝对路径、家庭关系词或业务数据；示例统一使用 `Q-0001`、`SHT-0001`、`ALT-0001`、`executor-a` 与合成占位内容。
- 提交前执行隐私扫描（正则检查 IPv4、URL/邮箱、token/key 赋值、`textSignals` 哨兵串等）；CI 不接入真实截图服务。

### 4.8 部署与知情提示（运维要求）

- 启用前由部署方确认：仅在必要工作区开启；已按适用法规与内部政策告知使用同一执行器机器的成员，并取得必要授权；优先只采集任务相关窗口。
- 建议仅在任务执行期间采集；不采集个人应用、聊天工具或与任务无关的桌面区域；执行器机器应使用独立工作账户或受管桌面。
- 令牌、`keywords.json` 与数据目录仅部署管理员可读；备份/迁移数据目录时把 `screen/` 视为敏感数据并遵守同样的保留期。
- 本规格不包含真实服务器地址、令牌、证书或部署脚本参数；部署细节沿用现有流程且不写入仓库。

## 5. 验收清单（供 Muse 复核勾选）

> 说明：以下条目供实现 PR（Antigravity 提交）与复核（Muse）逐项勾选；未实现或未验证的项保持未勾选并注明原因，不得用“理论通过”代替。带“（若适用于当前基线）”的条目按实现时 PR #24 是否已合并执行。

### A. 开关、配置与默认关闭

- [ ] **A1 默认关闭**：不设置任何 `AI_FARM_SCREEN_*` 变量启动云端队列服务，用 admin 令牌请求 `GET /api/screen/shots`，返回 `403` 且 `error` 含“画面监测未开启”；`GET /healthz` 的 `screenMonitor.enabled === false`；进程未创建 `<dataDir>/screen/`。
- [ ] **A2 显式开启**：设置 `AI_FARM_SCREEN_ENABLED=1` 且 `AI_FARM_SCREEN_WORKSPACES=engineering`，重启后 `/healthz` 的 `screenMonitor.enabled === true`；`engineering` 任务可上报，`accounting` 任务上报返回 `403`。
- [ ] **A3 配置缺失/非法 fail-safe**：只设 `AI_FARM_SCREEN_ENABLED=1` 而不设 `AI_FARM_SCREEN_WORKSPACES`，或工作区含非法值，服务仍可启动、`screenMonitor.enabled === false`、启动警告为通用文案且不泄露其他配置；`AI_FARM_SCREEN_RETENTION_DAYS=abc` 回退为 7 并警告。
- [ ] **A4 阈值配置**：分别以 `AI_FARM_SCREEN_FREEZE_SEC=60`、`AI_FARM_SCREEN_FREEZE_HASH_DISTANCE=0`、`AI_FARM_SCREEN_DEDUPE_SEC=120` 注入（或等价 `options.screen`）运行，检测行为随配置变化（见 E 组）。

### B. 鉴权与角色

- [ ] **B1 未鉴权**：不带 `Authorization` 头请求 `/api/screen/shots`（GET/POST）与 `/api/screen/shots/SHT-0001/image`，均返回 `401`，错误信息不回显任何令牌内容。
- [ ] **B2 错误令牌**：使用随机错误 Bearer 令牌请求上述端点返回 `401`；连续失败超过阈值触发 `429`（沿用现有鉴权失败限流）。
- [ ] **B3 角色矩阵**：`member` 调用 `POST /api/screen/shots` 返回 `403`；`executor` 调用 `GET /api/screen/shots`、单张元数据、图片、`POST /api/screen/prune`、`POST /api/alerts/{id}/ack` 均返回 `403`。
- [ ] **B4 方法校验**：对 `GET /api/screen/shots` 用 `DELETE`、对 `POST /api/screen/shots` 用 `GET`、对 `.../image` 用 `HEAD` 或 `POST`，返回 `405`（鉴权通过后）。
- [ ] **B5 令牌位置**：仅通过 URL 查询参数传令牌（无 `Authorization` 头）请求 `/api/screen/shots` 返回 `401`；响应头/响应体不包含任何令牌。

### C. 工作区隔离与上报校验

- [ ] **C1 列表隔离**：同时开启 `engineering` 与 `shared` 后，用 `engineering` 的 member 令牌调用 `GET /api/screen/shots`，只返回 `engineering` 与 `shared` 的截图；用 `accounting` member 看不到 `engineering` 截图；admin 可看到全部已开启工作区截图；未开启的工作区不出现任何截图。
- [ ] **C2 越权读取**：`accounting` member 请求 `engineering` 截图的元数据与图片均返回 `403`；请求 `?workspace=engineering` 返回 `403`；请求 `?workspace=unknown` 返回 `400`。
- [ ] **C3 上报角色与任务绑定**：executor 向本工作区（或 `shared`）且由本人执行中的任务上报返回 `201`；向他人执行中的任务上报返回 `403`；向其他工作区任务上报返回 `403`；`workerId` 与令牌不一致返回 `403`；`member` 上报返回 `403`。
- [ ] **C4 任务状态校验**：向 `pending`/`done`/`failed`/`cancelled` 任务上报返回 `409`；向不存在的 `taskId` 上报返回 `404`；缺 `taskId` 返回 `400`。
- [ ] **C5 图片格式与大小**：有效 PNG、JPEG、WebP（合成小图）上报均 `201` 且 `mime`/`ext`/`sizeBytes`/`contentHash` 正确；GIF/SVG/HTML 字节返回 `415`；声明 `mime` 与 magic bytes 不符返回 `415`；非法 base64 返回 `400`；解码后 > 2 MiB 返回 `413`；请求体 > 4 MiB 返回 `413`。
- [ ] **C6 字段校验**：`perceptualHash` 非 16 位十六进制返回 `400`；`capturedAt` 超过 24 小时以前或 60 秒以后返回 `400`；`width`/`height` 为 0、负数或非整数返回 `400`；`trigger` 非法、`textSignals` 超过 10 条或单条超过 200 字符返回 `400`。
- [ ] **C7 读取正确性**：`GET /api/screen/shots/{id}/image` 返回的字节与上传字节逐字节一致，`Content-Type`、`Content-Length`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Content-Disposition: inline` 均存在且正确；`GET /api/screen/shots/{id}` 与列表返回的元数据不含图片 base64 或 `textSignals`。
- [ ] **C8 列表分页与排序**：同一任务上传 3 张以上截图，列表按 `capturedAt` 降序排列，`limit`/`offset`/`hasMore`/`total` 正确；`?taskId=Q-0001`、`?since=<ms>` 过滤生效；访问 `/api/screen/shots/SHT-9999` 与 `/api/screen/shots/..%2Findex.json` 均返回 `404`。

### D. 存储、保留与清理

- [ ] **D1 存储位置与权限**：截图文件位于 `<dataDir>/screen/images/<workspace>/SHT-xxxx.<ext>`，元数据位于 `<dataDir>/screen/index.json`；不写入仓库工作区；`queue.json` 不包含图片数据或 `textSignals`。
- [ ] **D2 过期不可见**：注入可控时钟，上传截图后将时钟推进超过保留期（默认 7 天），`GET /api/screen/shots` 不包含该截图，单张元数据与图片返回 `404`；`/healthz.screenMonitor.retentionDays` 与配置一致。
- [ ] **D3 自动清理**：时钟推进并触发 `sweep`（或等待一个清扫周期）后，过期截图文件与元数据被删除，`index.json` 不再引用；重新加载服务不报错。
- [ ] **D4 管理员清理接口**：`POST /api/screen/prune` 以 admin 调用 `{ "taskId": "Q-0001" }` 仅删除该任务截图并返回 `deletedShots`/`deletedFiles`/`freedBytes`；`{ "clearAll": true }` 清空全部截图并删除图片文件；member/executor 调用返回 `403`；`maxAgeDays: -1` 返回 `400`。
- [ ] **D5 容量淘汰**：通过注入较小上限（或上传超过单任务上限）验证超出时淘汰最旧截图（元数据与文件），新截图仍保留，告警记录不因此崩溃或丢失。
- [ ] **D6 保留上限与损坏恢复**：把 `index.json` 写坏后重启，服务生成 `index.json.corrupt-*` 备份、重建空索引并输出通用警告，`/api/tasks` 与 `/api/alerts` 仍正常；索引中缺失图片文件的记录被剔除并警告。

### E. 检测规则与告警

- [ ] **E1 卡死告警**：任务 `running`，以可控时钟依次上报 t0、t0+45s、t0+90s 三张 `perceptualHash` 相同（`contentHash` 不同）的截图，第三次响应 `detection.alertsCreated` 含一个 ID；`GET /api/alerts?status=open&taskId=Q-0001` 出现 `kind: "screen_frozen"`、`severity: "high"`、`source: "screen"`、`shotId`/`firstShotId`/`lastShotId`/`evidenceKey`/`occurrences: 1`/`lastSeenAt` 字段且 `message` 为约定模板。
- [ ] **E2 哈希阈值**：同样时间序列但第三张与参考图汉明距离 > 阈值（如距离 3，默认阈值 2）→ 不产生告警且稳定段重置；在注入 `freezeHashDistance: 3` 或调整合成哈希距离 ≤ 阈值时产生告警；`contentHash` 完全相同的两张间隔 90 秒也产生告警。
- [ ] **E3 状态与分钟数边界**：任务状态为 `claimed` 时连续上报 90 秒不产生 `screen_frozen`；任务 `running` 下仅两张间隔 60 秒不产生（未到 90 秒），间隔 90 秒产生；非运行任务上报成功保存但不产生卡死告警。
- [ ] **E4 关键词全表**：对内置 20 个关键词逐一构造 `textSignals`（如 `["请确认是否继续"]` 命中多个，或单关键词一条）上报到活动任务，每个关键词至少有一个用例产生 `screen_waiting_confirmation`；命中多个关键词时 `matchedKeywords` 去重且按表内顺序排列；不提供 `textSignals` 时不产生该告警。
- [ ] **E5 大小写与整词边界**：`textSignals: ["Please CONFIRM to continue"]` 命中 `confirm`；`["The operation was confirmed"]` 不命中 `confirm`；中文 `["确认？"]` 不命中 `是否继续`；`["Continue?"]` 命中 `continue?`；`["waiting for input"]` 命中 `waiting for input`。
- [ ] **E6 关键词覆盖文件**：在 `<dataDir>/screen/keywords.json` 写入合法覆盖 `{ "zh": ["自定义提示"], "en": ["custom prompt"] }` 后重启，原内置词不再命中、自定义词命中；写入非法 JSON、空列表或超长词时回退内置表并输出通用警告，服务正常启动。
- [ ] **E7 文本信号不落库**：`textSignals` 含唯一哨兵串（如 `SENTINEL-RAW-SIGNAL 请确认`），上报后检查 `index.json`、告警记录、上传响应、列表响应、`GET /api/screen/shots/{id}` 与服务输出日志，均不出现 `SENTINEL-RAW-SIGNAL`；元数据与告警仅出现命中的固定关键词 `请确认`。
- [ ] **E8 去重窗口**：同一任务同一 `evidenceKey` 在 10 分钟内连续触发 3 次，只存在 1 条告警且 `occurrences === 3`、`lastSeenAt` 更新为最近一次时间、`alertsDeduped` 含该 ID；推进时钟超过 `dedupeWindowSec` 后再次触发，新建第 2 条告警并重新累计；同一任务换成不同关键词或不同参考哈希、或换成另一任务，立即新建告警。
- [ ] **E9 确认、误报与静音**：对画面告警 `POST /api/alerts/{id}/ack` 带 `{ "note": "已知长任务", "falsePositive": true, "muteMinutes": 30 }` 返回 `200`，告警 `status: "acknowledged"`、`falsePositive: true`、`acknowledgedBy` 为操作者、响应含 `mute.until ≈ now + 30 分钟`；30 分钟内同任务同类型的新候选不再新建（`detection.muted === true`），不同任务/不同类型不受影响；静音到期后恢复去重/新建评估；重复确认同一告警返回 `409`；非画面告警忽略 `falsePositive`/`muteMinutes` 并保持原行为。
- [ ] **E10 只提醒不改状态**：触发 `screen_frozen` 与 `screen_waiting_confirmation` 前后，任务记录的 `status`、`history`、`attempts`、`lease` 不发生变化；没有自动取消、重试或改派；`autoRerunBlocked === false`、`requiresHumanAction === true`。
- [ ] **E11 告警联动**：`GET /api/alerts` 与 `GET /healthz` 的 `openAlerts` 计数包含画面告警；`GET /api/alerts?taskId=Q-0001` 返回画面告警；`accounting` member 看不到 `engineering` 的画面告警；executor 请求 `/api/alerts` 仍返回 `403`。

### F. 限额、限流与稳定性

- [ ] **F1 上报限流**：同一 worker 在一分钟内上报超过 60 次（或注入较小限额）返回 `429` 且带 `Retry-After: 60`；等待令牌补充后恢复 `201`。
- [ ] **F2 并发与超时**：并发请求体超过现有上限（20）时新请求返回 `503` 且不崩溃；服务仍保持 `headersTimeout=15000`、`requestTimeout=30000`；上传大请求体不触发未捕获异常。
- [ ] **F3 既有回归**：现有单元测试全部通过；`/api/tasks`、`/api/alerts`、`/healthz` 原有字段与状态码不变（仅新增字段）；`check_swift.js` 仍为 0 错误 0 警告。

### G. 桌面端与 iOS 展示

- [ ] **G1 桌面端未开启态**：服务端关闭画面监测时，桌面端“云端队列”页显示“画面监测未开启（默认关闭）”提示，不展示空表假数据、不请求图片、不将其显示为故障；原有队列、告警、审批、执行器卡片不受影响。
- [ ] **G2 桌面端截图列表与查看**：服务端开启且已有截图时，“云端队列”页新增“画面监测”卡片，列出截图（ID、任务、工作区、采集时间、大小、命中关键词）并支持按任务筛选/刷新；点击“查看”才通过预加载白名单 IPC 经主进程读取 `GET /api/screen/shots/{id}/image` 并在应用内查看；令牌不出现在渲染层、DOM、localStorage 或日志；列表为空时显示“已开启，暂无截图”而非错误。
- [ ] **G3 桌面端画面告警**：现有“Watchdog 未确认告警”卡片展示 `screen_frozen` / `screen_waiting_confirmation` 标签与约定文案，提供“查看截图”跳转；点击“确认”走现有 `cloudAlertAck` 流程；“误报”操作能提交 `falsePositive: true`（可选静音分钟数）并在确认后刷新列表；告警操作日志仅含动作摘要与 ID，不含图片数据。
- [ ] **G4 桌面端跨工作区/角色如实显示**：服务端返回 `403/404`（如截图刚被清理）时，界面显示对应错误提示且不缓存旧图片；不提供上传/采集入口；工作台原有“屏幕截图”按钮保持“未接入”标注。
- [ ] **G5 iOS 展示（若适用于当前基线：`feat/ios-console` 已合并或在其上增量实现）**：在 iOS 云端遥控台中，服务端未开启时不显示截图区或显示“未开启”且不发截图请求；开启后可在画面告警卡片看到两类画面告警标签与约定文案，点击任务/告警进入截图查看页：先显示元数据列表，点选后才加载图片；仅只读查看（可复用现有告警确认/误报入口），不提供截图上传、删除、清理或任何远程操控入口。
- [ ] **G6 iOS 隐私与兼容**：截图不写入相册/Documents/磁盘缓存（使用 ephemeral 会话）；App 进入非活跃状态时现有隐私遮罩覆盖截图视图；新增模型字段均为可选或带默认值，旧 `/healthz`、`/api/tasks`、`/api/alerts` 负载可正常解码；无障碍标签不含画面内容；`models.swift`/`CloudConsoleModels.swift` 改动后可编译（以实际构建/静态检查记录为准）。

### H. 隐私、日志与仓库卫生

- [ ] **H1 日志扫描**：完整跑一遍上传（含哨兵 `textSignals`、PNG/JPEG/WebP、>2 MiB、`403/409/415/429` 错误）后，扫描云端服务 stdout/stderr、桌面端日志、执行器日志：不出现图片 base64 片段、哨兵串、`textSignals` 原文、令牌或 Authorization 头。
- [ ] **H2 错误响应扫描**：触发 `400/401/403/404/409/413/415/429/500/503`，响应体均为 `{ ok: false, error }` 且不含请求体、图片数据、`textSignals`、文件绝对路径、堆栈或令牌。
- [ ] **H3 仓库卫生**：新测试只使用合成小图（非真实截图）；`git status` 中无 `data/`、`screenshots/`、`*.log`、`*.corrupt-*`、`keywords.json` 或任何真实企业/个人信息；`git diff --cached` 与新增文档不含真实域名/IP、主机名、令牌、个人绝对路径、家庭关系词或业务数据。
- [ ] **H4 文档一致性**：实现与本文差异（若有）已更新到本设计文档或在 PR 中逐条说明理由；README/AGENTS/HANDOVER 中关于截图的“未实现/未接入”表述按实际实现状态同步且不夸大（默认关闭、需显式开启）。

## 6. 与 Sharkode 等同类工具的差异

### 6.1 对比范围说明

- 本节“Sharkode 等同类工具”指面向桌面与手机协同、具备画面查看/语音互动/远程协助等能力的同类产品类别。不引用、不复制其界面、代码、素材或商标；由于同类产品版本与商用条款可能变化，本节只按**能力类别**做取舍，不逐项断言某个具体版本的功能细节。
- 对比的共同前提：都承认“接口状态可能不准，画面是更接近事实的兜底信号”；差异在于采集边界、交互方式与控制权归属。

### 6.2 借鉴点（吸收思路，不复制实现）

| 借鉴点 | 本设计的落地方式 | 理由 |
| --- | --- | --- |
| 画面作为状态佐证，而非唯一事实源 | 只在任务 `running` 时用哈希稳定性兜底，接口状态、心跳、租约仍是主状态机 | 避免画面误判反向污染调度状态；离线、排队、完成态不误报 |
| “状态 + 截图”结合看 | `/api/alerts` 同时保留任务状态与截图元数据/`shotId`，桌面与 iOS 从告警一键看对应截图 | 人工确认更快，避免只看状态被“假运行”欺骗，或只看图不知任务上下文 |
| 提醒而非自动接管 | 画面异常只生成 Watchdog 告警，不改任务、不自动点击/重试/审批 | 误报成本低、可审计，符合现有“有副作用任务不自动重跑”的安全边界 |
| 轻量截图与历史对比 | 周期/事件单张截图 + 64 位感知哈希 + 内容哈希，列表只取元数据、点开才取图 | 足以识别卡死与等待确认，存储/带宽/隐私暴露面远小于录屏与实时流 |
| 多端只读查看 | 桌面端“云端队列”与 iOS 云端遥控台只读展示；令牌分权、工作区隔离 | iPhone 用于监督而非操控，延续项目“iOS 只读监督”的决策 |
| 默认隐私保护、显式授权 | 服务端 + 执行器双开关、工作区白名单、默认 7 天保留、日志禁记、点开才加载 | 企业桌面画面敏感，默认不采集是最小风险的合规起点 |
| 品牌/声音/交互的克制 | 不使用语音播报或语音唤醒；告警沿用现有列表与角标 | 不引入麦克风权限与噪声，不扩大隐私与依赖面 |

### 6.3 不借鉴点及理由

| 不借鉴的能力 | 同类工具常见做法 | 本设计的选择 | 不借鉴的理由 |
| --- | --- | --- | --- |
| 语音交互（语音指令、语音对话、语音播报） | 手机端按住说话下发指令，或语音播报任务状态 | 完全不采集麦克风、不做语音识别与播报 | ① 麦克风采集会把隐私暴露面从“任务截图”扩大到“环境声音”，与最小采集冲突；② 语音指令需要自然语言解析与确认链路，误识别可能触发真实操作，违背“提醒而非接管”；③ 当前场景下桌面/iOS 的可视化告警与现有文本日志已足够，语音只增加依赖、权限申请与测试成本；④ 属于第 1.3 节明确非目标 N2 |
| 实时画面串流（持续推流/实时观看） | 通过 WebRTC/HLS/MJPEG/长连接持续推送屏幕画面，手机随时“盯屏” | 仅周期/事件上传单张截图，点开历史图按需读取 | ① 持续串流等同于持续录屏与实时监控，隐私暴露与合规风险显著放大；② 带宽、服务端连接数与转码成本高，而“卡死 + 等待确认”用 15 秒级单图与哈希即可判定；③ 现有服务定位是轻量纯 Node HTTP 队列与只读查看，不引入媒体服务器/WebRTC 依赖，避免扩大攻击面与运维复杂度；④ 属于非目标 N1 |
| 远程输入与操控（远程点击、键盘注入、远程桌面接管） | 在手机端直接点按桌面画面、输入文字、审批弹窗或接管键鼠 | 只读查看 + 人工在受控终端处理；不提供任何输入注入或自动点击 | ① 远程输入是不可逆动作，误点、误审批、误输入的代价高，且需处理会话劫持、令牌泄露、越权跨工作区等安全风险；② 与项目既有 GUI 护栏（默认 `observe`，仅 `approved_step` 白名单动作、敏感快照不回传）冲突，也违背“iOS 只读监督、画面只兜底”的定位；③ 现有系统中任务审批、告警确认已有独立、可审计的接口（`/api/tasks/{id}/approve`、`/api/alerts/{id}/ack`），无需通过模拟输入绕过；④ 属于非目标 N3 |
| 连续录屏/云端视频归档 | 7×24 录制屏幕并回放 | 仅保留默认 7 天的周期截图，容量上限自动淘汰 | ① 存储与隐私成本随录制时长线性增长；② 本功能只回答“是否卡死/是否在等待确认”，不承担审计录像职责；③ 属于非目标 N4 |
| 服务端 OCR 全文留存 | 识别截图全部文字后入库、检索、分析 | 初版只匹配执行器附带的可选短文本信号，仅存命中的固定关键词，原文即用即弃 | ① 全文 OCR 会把截图中的公司/业务信息转成可检索文本，扩大敏感数据面；② 引入 OCR 依赖与解析风险；③ 关键词命中已足够触发提醒；④ 属于非目标 N5 |

### 6.4 一句话定位

> 同类工具倾向于把手机变成“随时看屏、说话、点屏”的远程入口；AI Farm 的画面监测只做**任务运行期间的周期截图 + 哈希/关键词兜底告警 + 工作区隔离的只读查看**：接口管状态，画面管兜底，人来做决定。
