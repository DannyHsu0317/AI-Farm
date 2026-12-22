# 测试

四个脚本 + iOS 契约校验，桌面端共 **278+ 项用例**（core 162 / regression 99 / responsive 17 / monitor 131，其中 core 162、monitor 131、iOS 静态自检 0 错误已在 2026-12-22 本轮实测通过；regression/responsive 需启动 Electron 开发实例后运行）。
iOS 数据契约 **44 项**（真实用户数据 + 真实 TLS 证书 + Tailscale 实测）。

| 脚本 | 用例数 | 需要应用在运行 | 说明 |
|---|---|---|---|
| `core.test.js` | 143 | 否 | 纯 Node，直接 require `src/core/*` |
| `regression.test.js` | 99 | 是（CDP 19230） | 走真实 IPC 与真实磁盘写入 |
| `responsive.test.js` | 17 | 是（CDP 19230） | 注入宽度与计算样式检查 |
| `monitor.test.js` | 131 | 否 | 真实 HTTP/HTTPS/WS 请求（临时目录 + 夹具数据） |
| `ios/tools/api_contract_check.js` | 44 | 否 | 启动临时监控服务，逐字段校验 iOS Codable 模型 |

## 单元测试（不需要启动 Electron）

```bash
node tests/core.test.js
```

覆盖：成员标准化、路径占位符、配置导入导出往返、导出密钥清洗（`env` / URL 账密 / `warnings`）、
导入不改动入参、任务编号与状态流转、交接提示词字段完整性、结果审核流转、成员状态语义与运行态语义、
客户端路径占位符、连接来源 `connSource` 落盘往返、文件权限边界（含以 `baseDir` 为基准的安装版场景）、
外部 AI Agent（Meta Muse 默认配置与 5 项能力标签、id / 能力 / 规则标准化与往返、旧配置升级补齐）、
网页入口接入判定与展示状态（不伪造在线）、任务记录新字段（派发时间 / 结束时间 / 失败原因 / 授权记录）、
**AI Farm 2.0：已取消状态与流转、任务类型 / 父子任务 / dependsOn 依赖检查、
统一 Agent Adapter（schemaVersion=2、Provider 识别、三态状态分离、权限范围 READ/ANALYZE/EXECUTE/APPROVE）**。

## 集成回归测试（需要应用在运行）

启动应用并开启调试端口：

```bash
npm start -- --remote-debugging-port=19230
```

然后：

```bash
node tests/regression.test.js
```

覆盖 26 组：十一个页面跳转（含成员工作台 / 模型服务）、任务创建/更新/删除、交接提示词生成与落盘、
交接状态流转（验证不会误置「运行中」）、结果回收、审核流转（含成员运行态同步）、
权限边界拦截（含 `../` 穿越）、配置导入导出（不含密钥）、备份、MCP 登记与重复校验、
输出目录真实落盘、项目新建/删除缓存同步、导入配置包缓存同步、`probe:all` 探测接口、
外观三态切换（深色 / 浅色 / 跟随系统）、Meta Muse 成员字段、Meta Muse 任务全流程
（含授权记录与已完成统计）、分配规则与网页入口校验、启用 / 停用不改变连接状态、
**统一 Agent Adapter（6 成员 / schemaVersion=2 / 三态状态 / 权限范围）、
成员工作台页面（专属操作 + 未接入标注 + 成员切换）、
任务取消与依赖检查（服务端强制：依赖未就绪拒绝派发、非法流转拒绝）、
模型服务（注册表 / 未启用拒绝 / 未配置密钥如实报错 / 探针 / 用量审计）、模型服务页面**。

> 说明：集成测试通过 CDP 连接运行中的应用，需要 `tests/cdp.js`。
> 端口默认 19230，如需修改请同时改 `tests/cdp.js` 与 `tests/regression.test.js` 内的端口。

## 视觉一致性测试（需要应用在运行）

```bash
npm start -- --remote-debugging-port=19230
node tests/responsive.test.js
```

覆盖：1040/1280/1400/1920 四种宽度下的横向溢出、文字裁剪、
过窄单元格；字号层级递减；主题色分工（选中项橄榄绿、主按钮蓝）；
奶蛙素材尺寸一致性（36 张图 0 破图，含 6 张成员头像）。

## 监控服务测试（不需要启动 Electron）

```bash
node tests/monitor.test.js        # 131 项，临时目录 + 夹具数据，真实 HTTP/HTTPS/WS
```

覆盖：配置与令牌自动生成、TLS 证书与缺证书拒绝启动、鉴权（含 WS 鉴权与限流不触发）、
8 个只读接口 + 文件预览 + 只读约束（POST → 405，数据文件零改动）、分页 / 筛选 / 日志去重与
增量游标 / 历史 / 结果 / 系统健康、WebSocket（hello + snapshot + ping/pong + 变更推送 +
resync 全量同步 + 45s 心跳超时 4001）、四态状态（调度停止 / 数据过期 / Agent 未连接 /
心跳写入清理）、访问日志落盘（token 清洗）、
**AI Farm 2.0：`/api/v1/monitor/*` 版本化 API（schemaVersion=2 / featureFlags /
agents/{id} / agents/{id}/capabilities / 旧路径向后兼容 / v1 同样只读）**。

## iOS 数据契约校验（对真实用户数据）

```bash
node ios/tools/api_contract_check.js   # 44 项，默认 %APPDATA%\AI 调度台
```

启动临时监控服务（真实证书 + 令牌），逐一请求 iOS 端会调用的全部接口与 WebSocket，
校验 Codable 模型要求的字段存在性与类型（overview / agents / tasks / taskDetail / logs /
history / results / system / filePreview / snapshot / v1 adapter 与 capabilities / hello 协商），
并验证只读拒绝用例（路径穿越 403、原件目录 403、错误令牌 401）。
